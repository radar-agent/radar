// `radar doctor`: compares the database with git and the disk, and says what's wrong. With `fix`, it prunes git's
// dead worktree entries, adds what the schema lacks and repairs clean slots; it never deletes a directory.
import { readdirSync } from "node:fs";
import { repairSchema, schemaDrift } from "../data/db.ts";
import { countExpiredClaims } from "../data/queries/onboarding.ts";
import { githubReadProblem } from "../forge/github/read-token.ts";
import { forgeStatus } from "../forge/manage.ts";
import { pickHarness } from "../harness/index.ts";
import { adapter } from "../harness/registry.ts";
import type { AttendedCtx } from "../lead/attended.ts";
import { withheld } from "../lib/agent-env.ts";
import { ignoredSettings } from "../lib/config.ts";
import { budgetProblem, diskSpace } from "../lib/hygiene.ts";
import { moduleStatus, point } from "../lib/modules.ts";
import { nowMs } from "../lib/time.ts";
import { git } from "../pool/git.ts";
import { health, listRepos, type PoolCtx, reclaimBorrowed, releaseSlot, repairSlot, slotsOf } from "../pool/pool.ts";
import { loopRuns } from "../tasks/loop.ts";
import { prerequisites } from "./onboarding.ts";

/** A module's checks (each a line: whether it's a problem, what it found, how to fix it). */
export const DOCTOR_CHECKS = point<(c: AttendedCtx) => { bad: boolean; what: string; fix?: string }[]>("doctor-checks");

/** Runs every check, writing each line as it goes (`✓`/`✗` and what it found, then what was fixed); returns how many
 *  problems it found. */
export function doctor(c: AttendedCtx, fix: boolean, write: (line: string) => void): number {
  const pc: PoolCtx = { db: c.db, home: c.home, log: c.log, actor: c.actor, budget: c.cfg.budget };
  let problems = 0;
  const say = (bad: boolean, s: string) => {
    if (bad) problems++;
    write(`${bad ? "✗" : "✓"} ${s}\n`);
  };
  for (const p of prerequisites(c.cfg)) {
    say(!p.ok, p.what);
    if (p.fix) write(`    fix: ${p.fix}\n`);
  }
  const ignored = ignoredSettings(c.home);
  if (ignored.length) {
    say(true, `config.json has settings this Radar doesn't know, so it passes them over: ${ignored.join(", ")}`);
    write(
      "    fix: a newer Radar wrote them (update this one, and restart anything still running the old one), or they're misspelt (radar settings names each)\n",
    );
  }
  for (const m of moduleStatus().skipped) say(true, `module ${m.id} isn't loaded: ${m.why}`);
  if (loopRuns()) say(false, "the development loop runs");
  else {
    say(true, "nothing runs the development loop: workers' hand-backs wait in review unchecked, and PRs are only read");
    write("    fix: load a module that runs it (the flows module, src/cli/modules.ts), so work is checked, reviewed and delivered\n");
  }
  for (const check of DOCTOR_CHECKS.list()) {
    let lines: { bad: boolean; what: string; fix?: string }[];
    try {
      lines = check(c);
    } catch (e) {
      lines = [{ bad: true, what: `a module's check failed: ${(e as Error).message}` }];
    }
    for (const l of lines) {
      say(l.bad, l.what);
      if (l.fix && l.bad) write(`    fix: ${l.fix}\n`);
    }
  }
  const space = diskSpace(c.home.root);
  const budget = budgetProblem(c.home.root, c.cfg.budget, space);
  say(Boolean(budget), budget ?? `${(space.freeBytes / 2 ** 30).toFixed(0)} GiB free`);
  const trash = readdirSync(c.home.trash).filter((n) => !n.startsWith("."));
  say(trash.length > 0, trash.length ? `${trash.length} item(s) in trash (radar trash empty)` : "trash is empty");
  const drift = schemaDrift(c.db);
  say(
    drift.length > 0,
    drift.length
      ? `the database lacks what its migrations define (an old process, or a migration edited after it ran):\n${drift.map((d) => `    ${d.table}${d.column ? `.${d.column}` : ""}${d.index ? ` index ${d.index}` : ""}${d.fixable ? "" : " (can't be added in place)"}`).join("\n")}`
      : "the database matches its migrations",
  );
  if (drift.length && fix) {
    const left = repairSchema(c.db);
    write(`  fixed: added ${drift.length - left.length} of ${drift.length}\n`);
  }
  for (const r of listRepos(c.db)) {
    const h = health(pc, r);
    const total = h.slots.free + h.slots.leased + h.slots.broken;
    say(
      total > r.pool_size,
      `${r.name}: ${total}/${r.pool_size} slots (${h.slots.free} free, ${h.slots.leased} leased, ${h.slots.broken} broken)`,
    );
    const forge = forgeStatus(r, c.cfg);
    if (forge) say(forge.bad, `${r.name}: ${forge.what}`);
    if (h.prunable.length) {
      say(true, `${r.name}: git lists ${h.prunable.length} worktree(s) whose directory is gone`);
      if (fix) {
        git(r.path, ["worktree", "prune"]);
        write("  fixed: git worktree prune (metadata only)\n");
      }
    }
    if (h.foreign.length)
      say(
        false,
        `${r.name}: ${h.foreign.length} other worktree(s) not managed by Radar (left alone):\n${h.foreign.map((p) => `    ${p}`).join("\n")}`,
      );
    for (const idx of h.missing) {
      say(true, `${r.name}/slot-${idx}: directory is missing`);
      if (fix) repairSlot(pc, r.name, idx);
    }
    for (const s of slotsOf(c.db, r.name).filter((x) => x.state === "broken" && !h.missing.includes(x.idx))) {
      say(true, `${r.name}/slot-${s.idx}: broken (${s.broken_why})`);
      if (fix) {
        try {
          repairSlot(pc, r.name, s.idx);
          write("  fixed: clean again\n");
        } catch (e) {
          write(`  not fixed: ${(e as Error).message}\n`);
        }
      }
    }
    for (const idx of h.abandoned) say(true, `${r.name}/slot-${idx}: borrowed for a push or a PR by a process that's gone`);
    if (fix && h.abandoned.length) {
      const freed = reclaimBorrowed(pc, r.name);
      write(`  fixed: gave back ${freed.length} of ${h.abandoned.length}\n`);
    }
    for (const idx of h.orphaned) {
      const s = slotsOf(c.db, r.name).find((x) => x.idx === idx);
      say(
        true,
        `${r.name}/slot-${idx}: leased to ${s?.ticket}, which nothing runs in any more (radar pool repair ${r.name} ${idx} gives it back; the conductor does within a tick)`,
      );
      if (fix && s?.ticket) releaseSlot(pc, s.ticket);
    }
  }
  const stale = countExpiredClaims(c.db, nowMs());
  say(stale > 0, stale ? `${stale} claim(s) with an expired lease (the conductor reaps them)` : "no stale claims");
  const writable = githubReadProblem(c);
  say(Boolean(writable), writable ?? `agents read GitHub with a read-only token (${c.cfg.agentGithubToken})`);
  const kept = withheld(adapter(pickHarness(c.cfg).name).env, { pass: c.cfg.agentEnvPass });
  say(
    false,
    kept.length
      ? `agents don't get ${kept.length} credential-looking variable(s) your shell exports: ${kept.join(", ")} (move what Radar needs into its vault: radar secret set NAME)`
      : "your shell exports no credentials for agents to inherit",
  );
  return problems;
}
