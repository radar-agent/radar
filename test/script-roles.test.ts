// Script roles (src/conductor/script.ts): a role whose body is commands runs them instead of an agent, through the real
// conductor and worker, each command checked by the policy; it hands back as an agent does (its own `radar done`, or the
// one Radar adds), spends no tokens and is never a quick death; one that fails gives the work to the next rule's role,
// and a script never runs twice in a row on one ticket. `radar workflow repeats` finds the runs one could replace.

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, test } from "node:test";
import { gateReviewers } from "../src/conductor/worker.ts";
import { runWorker } from "../src/conductor/worker-api.ts";
import { nowMs } from "../src/lib/time.ts";
import { noteCall } from "../src/policy/stuck.ts";
import { createRole, undoOf } from "../src/roles/edit.ts";
import { loadRole } from "../src/roles/roles.ts";
import { chooseRole } from "../src/tasks/stage-roles.ts";
import { createTicket, patchTicket } from "../src/tasks/tickets.ts";
import { repeats } from "../src/workflows/repeats.ts";
import { setWorkflow } from "../src/workflows/workflows.ts";
import { g } from "./helpers.ts";
import { Sim } from "./sim.ts";

const ME = "human:sam";
const LEAD = "agent:lead";
let sim: Sim | null = null;
const saved = { PATH: process.env.PATH, RADAR_HOME: process.env.RADAR_HOME };
afterEach(() => {
  sim?.close();
  sim = null;
  process.env.PATH = saved.PATH;
  if (saved.RADAR_HOME === undefined) delete process.env.RADAR_HOME;
  else process.env.RADAR_HOME = saved.RADAR_HOME;
});

/** A role file of your own. */
function role(s: Sim, name: string, front: string, body: string) {
  mkdirSync(s.w.home.roles, { recursive: true });
  writeFileSync(join(s.w.home.roles, `${name}.md`), `---\ndescription: ${name}, for the tests\n${front}\n---\n${body}\n`);
}

/** `radar` on the PATH a script's commands see, run from this checkout against the sim's home. */
function radarOnPath(s: Sim) {
  const bin = mkdtempSync(join(tmpdir(), "radar-bin-"));
  const main = resolve(import.meta.dirname, "../src/cli/main.ts");
  writeFileSync(join(bin, "radar"), `#!/bin/sh\nexec "${process.execPath}" "${main}" "$@"\n`);
  chmodSync(join(bin, "radar"), 0o755);
  process.env.PATH = `${bin}:${saved.PATH}`;
  process.env.RADAR_HOME = s.w.home.root;
}

const exitOf = (s: Sim, id: string) =>
  JSON.parse(
    (s.db.prepare("SELECT payload FROM events WHERE kind = 'agent_exit' AND ticket = ? ORDER BY rowid DESC").get(id) as { payload: string })
      .payload,
  );
const runOf = (s: Sim, id: string, epoch: number) =>
  ({ ...(s.db.prepare("SELECT role, route, account FROM workers WHERE ticket = ? AND epoch = ?").get(id, epoch) as object) }) as Record<
    string,
    unknown
  >;

test("a script role runs its commands instead of an agent, commits in the checkout and hands back with its own radar done", async () => {
  sim = new Sim({ start: new Date().toISOString() });
  radarOnPath(sim);
  role(
    sim,
    "regen",
    "script: true\ntools: [bash, read]",
    [
      "Regenerates the API client.",
      "",
      "```sh",
      "# the generator's output, committed",
      `echo "export const client = 2;" \\`,
      "  > client.ts",
      "git add client.ts",
      // A script gets an agent's environment, which leaves the tests' GIT_AUTHOR_* out: it names its own author.
      'git -c user.name=t -c user.email=t@t commit -qm "chore: regenerate the API client"',
      // Committed work opens a PR, which needs a draft; done with it unshipped goes through the review gate.
      `printf '# Regenerate the API client\\n\\nRan the generator.\\n' > "$RADAR_PR_DRAFT"`,
      'radar done "$RADAR_TICKET" --status done --handoff "regenerated the client"',
      "```",
    ].join("\n"),
  );
  assert.deepEqual(loadRole(sim.w.home, "regen").script, [
    'echo "export const client = 2;" > client.ts',
    "git add client.ts",
    'git -c user.name=t -c user.email=t@t commit -qm "chore: regenerate the API client"',
    `printf '# Regenerate the API client\\n\\nRan the generator.\\n' > "$RADAR_PR_DRAFT"`,
    'radar done "$RADAR_TICKET" --status done --handoff "regenerated the client"',
  ]);
  const t = sim.ticket("Regenerate the API client");
  patchTicket(sim.db, ME, t.id, { role: "regen" });
  assert.deepEqual(await sim.tick(), [t.id]);
  const epoch = sim.get(t.id).claim_epoch;
  assert.deepEqual(runOf(sim, t.id, epoch), { role: "regen", route: "script", account: "script/default" }, "no model picked");
  const slot = sim.get(t.id);
  // The gate's reviewers, faked: no findings (no reviewer's harness runs in a test).
  const real = gateReviewers.make;
  gateReviewers.make = () => ({
    review: () => [{ source: "claude/subscription/opus", findings: [] }],
    verify: () => ({ verdict: "plausible", reason: "" }),
  });
  try {
    assert.equal(await runWorker(sim.wc, t.id, epoch), 0);
  } finally {
    gateReviewers.make = real;
  }
  const after = sim.get(t.id);
  // Its commit hasn't shipped, so its done went through the review gate, which passed it. This repo has no git host to
  // open the PR on, so it waits in review, never done without one.
  assert.equal(after.status, "review");
  assert.match(after.handoff ?? "", /regenerated the client/);
  assert.match(after.handoff ?? "", /No PR: .*git host/);
  assert.equal(sim.db.prepare("SELECT COUNT(*) AS n FROM events WHERE ticket = ? AND kind = 'gate'").get(t.id)?.n, 1);
  assert.equal(exitOf(sim, t.id).quick, false);
  assert.equal(
    sim.db.prepare("SELECT COUNT(*) AS n FROM run_context WHERE ticket = ? AND role = 'regen'").get(t.id)?.n,
    0,
    "no starting context: no agent (the gate's reviewers are agents)",
  );
  assert.ok(slot.branch);
  assert.match(g(sim.w.clone, "log", "-1", "--format=%s", `refs/heads/${slot.branch}`), /regenerate the API client/);
});

test("a script without its own radar done gets the one an agent would run", async () => {
  sim = new Sim({ start: new Date().toISOString() });
  radarOnPath(sim);
  role(sim, "tally", "script: true\ntools: [bash, read]\nread_only: true", "echo 42 open issues");
  const t = createTicket(sim.db, ME, { title: "Count the open issues", status: "todo", role: "tally" });
  assert.deepEqual(await sim.tick(), [t.id]);
  assert.equal(await runWorker(sim.wc, t.id, sim.get(t.id).claim_epoch), 0);
  const after = sim.get(t.id);
  assert.equal(after.status, "done", "no repository: done, as radar done would");
  assert.match(after.handoff ?? "", /The tally script ran its 1 command/);
});

test("a failing or refused script gives the work to the next rule's role, and isn't chosen again with nothing changed", async () => {
  sim = new Sim({ start: new Date().toISOString() });
  role(sim, "quick-fix", "script: true\ntools: [bash, read]", "pnpm generate\ngit push origin HEAD");
  setWorkflow(
    sim.db,
    sim.w.home,
    LEAD,
    "client",
    { stages: { build: [{ role: "quick-fix", when: { title: "client" } }, { role: "coder" }] } },
    "try the generator first",
  );
  const t = sim.ticket("Regenerate the client");
  assert.deepEqual(await sim.tick(), [t.id]);
  const epoch = sim.get(t.id).claim_epoch;
  assert.equal(runOf(sim, t.id, epoch).role, "quick-fix");
  assert.notEqual(await runWorker(sim.wc, t.id, epoch), 0);
  const after = sim.get(t.id);
  assert.ok(sim.queued(t.id), "its run wants the next worker");
  assert.equal(after.attempts, 0, "not the ticket's fault: no attempt spent");
  assert.match(after.last_error ?? "", /the quick-fix script failed: command 1 exited with \d+: `pnpm generate`/);
  assert.match(after.handoff ?? "", /this run is the next role in line/);
  assert.equal(exitOf(sim, t.id).quick, false, "a failing script is no quick death");
  assert.equal(sim.count("workers_held"), 0);
  const next = chooseRole({ db: sim.db, home: sim.w.home }, { ticket: sim.get(t.id), advise: true });
  assert.equal(next.role, "coder", "the next rule");
  assert.equal(next.workflow, "client@1");

  // A refused command ends the script before it runs: `git push` is never a worker's.
  role(sim, "quick-fix", "script: true\ntools: [bash, read]", "git push origin HEAD");
  const u = sim.ticket("Push the client");
  patchTicket(sim.db, ME, u.id, { role: "quick-fix" });
  sim.advance("1m");
  assert.ok((await sim.tick()).includes(u.id));
  assert.notEqual(await runWorker(sim.wc, u.id, sim.get(u.id).claim_epoch), 0);
  assert.match(sim.get(u.id).last_error ?? "", /command 1 was refused: `git push origin HEAD`/);
  const again = chooseRole({ db: sim.db, home: sim.w.home }, { ticket: sim.get(u.id) });
  assert.notEqual(again.role, "quick-fix", "even the ticket's own role, when it's a script that just ran");
  assert.ok(again.skipped.some((s) => /quick-fix is a script that ran on it with nothing changed since/.test(s)));
});

test("a script that exits by a code its role names hands the work on: nothing failed, no attempt spent", async () => {
  sim = new Sim({ start: new Date().toISOString() });
  role(sim, "triage", "script: true\ntools: [bash, read]\nexits: 2=handed-on", "echo not shared with the base\nexit 2");
  assert.deepEqual(loadRole(sim.w.home, "triage").exits, { 2: "handed-on" });
  setWorkflow(
    sim.db,
    sim.w.home,
    LEAD,
    "triage-first",
    { stages: { build: [{ role: "triage", when: { title: "client" } }, { role: "coder" }] } },
    "triage first",
  );
  const t = sim.ticket("Fix the client");
  assert.deepEqual(await sim.tick(), [t.id]);
  const epoch = sim.get(t.id).claim_epoch;
  await runWorker(sim.wc, t.id, epoch);
  const after = sim.get(t.id);
  assert.ok(sim.queued(t.id), "its run wants the next worker");
  assert.equal(after.attempts, 0);
  assert.equal(after.last_error ?? null, null, "no error: it handed on as planned");
  assert.match(after.handoff ?? "", /The triage script handed this on \(exit 2\)[\s\S]*not shared with the base/);
  assert.equal(sim.count("script_failed"), 0);
  assert.equal(sim.count("script_handed_on"), 1);
  assert.equal(chooseRole({ db: sim.db, home: sim.w.home }, { ticket: sim.get(t.id) }).role, "coder");

  // Any other exit still fails, and an exit no script role may name is refused when the role is read.
  role(sim, "triage", "script: true\ntools: [bash, read]\nexits: 2=handed-on", "exit 3");
  const u = sim.ticket("Fix the client again");
  sim.advance("1m");
  assert.ok((await sim.tick()).includes(u.id));
  await runWorker(sim.wc, u.id, sim.get(u.id).claim_epoch);
  assert.match(sim.get(u.id).last_error ?? "", /the triage script failed: command 1 exited with 3/);
  role(sim, "bad", "script: true\ntools: [bash, read]\nexits: 2=retry", "exit 2");
  assert.throws(() => loadRole(sim?.w.home as never, "bad"), /an exit is <code 1-255>=<handed-on>/);
});

test("radar role new --script writes a script role; undoing it puts the prompt back", () => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z" });
  const r = createRole(sim.db, sim.w.home, ME, "gen-client", {
    description: "Regenerates the API client when only its generated code is stale",
    script: "pnpm generate\ngit commit -am 'chore: regenerate'",
  });
  assert.deepEqual(r.script, ["pnpm generate", "git commit -am 'chore: regenerate'"]);
  assert.throws(
    () => createRole(sim?.db as never, sim?.w.home as never, ME, "both", { description: "x", script: "true", prompt: "y" }),
    /--script or --prompt, not both/,
  );
  const researcher = loadRole(sim.w.home, "researcher");
  assert.deepEqual(undoOf(sim.w.home, "researcher", { script: "echo hi" }), { script: "", prompt: researcher.body });
});

test("radar workflow repeats finds a stage's runs that ran the same commands and changed nothing by hand", async () => {
  sim = new Sim({ start: new Date().toISOString(), poolSize: 4, maxWorkers: 4 });
  const s = sim;
  const same = ["one", "two", "three"].map((x) => s.ticket(`Regenerate the client, ${x}`));
  const judged = s.ticket("Fix the parser");
  assert.equal((await s.tick()).length, 4);
  const call = (id: string, tool: "bash" | "edit", input: Record<string, unknown>) =>
    noteCall(s.db, id, s.get(id).claim_epoch, { tool, name: tool === "bash" ? "Bash" : "Edit", input, cwd: "/w" }, false);
  for (const [i, t] of same.entries())
    for (const command of [
      "git status",
      "pnpm generate:client",
      "git add src/client",
      `git commit -m "chore: regenerate the client (${i})"`,
      "radar pr push-fast-forward",
      `radar done ${t.id} --handoff "regenerated"`,
    ])
      call(t.id, "bash", { command });
  call(judged.id, "bash", { command: "pnpm generate:client" });
  call(judged.id, "edit", { file_path: "src/parse.ts" });
  process.env.RADAR_WORKER_COMMAND = JSON.stringify(["sh", "-c", "exit 0"]);
  try {
    for (const t of [...same, judged]) await runWorker(s.wc, t.id, s.get(t.id).claim_epoch);
  } finally {
    delete process.env.RADAR_WORKER_COMMAND;
  }
  const found = repeats(s.db, nowMs() - 3600_000);
  assert.deepEqual(
    found.map((r) => ({ stage: r.stage, runs: r.runs, tickets: r.tickets, commands: r.commands })),
    [
      {
        stage: "build",
        runs: 3,
        tickets: 3,
        commands: ["pnpm generate:client", "git add src/client", 'git commit -m "…"', "radar pr push-fast-forward"],
      },
    ],
    "reads and radar done left out, quoted text stood in for; the run that edited a file by hand isn't one",
  );
  assert.deepEqual(repeats(s.db, nowMs() - 3600_000, { min: 4 }), [], "three runs are under a minimum of four");
});
