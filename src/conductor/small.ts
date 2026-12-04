// Work on small models (docs/plans/small-models.md). A small or local model is fine at bounded work and weak at
// judgement: staying in scope, picking the simple fix, handing back. Each miss used to become rounds of review on a
// frontier model, which cost more than the small model saved. So, for code on a small model:
//
//   1. A frontier model plans first: a read-only pass that writes the spec (the files, the change, the test, what's
//      out of scope, how big it should be). The small model only carries it out.
//   2. Code checks before any review: the commits are on the ticket's branch, and the change stays inside the spec's
//      files and near its size. A miss goes straight back with the reason; no model reads it.
//   3. It stops early: a run past its time limit, a second failed check, or one blocked review moves the ticket to a
//      frontier configuration instead of another round on the small one.

import { type Db, event } from "../data/db.ts";
import { latestPlan, openPlan, refusedPlan } from "../data/queries/conductor.ts";
import * as tickets from "../data/tables/tickets.ts";
import * as workers from "../data/tables/workers.ts";
import { modelInfo } from "../harness/registry.ts";
import { parseRoute, type Route, routeText } from "../harness/routes.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { run } from "../lib/run.ts";
import { excluded } from "../review/gate.ts";
import { loadRole } from "../roles/roles.ts";
import { createTicket, getTicket, patchTicket, relate, type Ticket } from "../tasks/tickets.ts";

/** The label on a ticket that left small models: it never runs on one again. */
export const ESCALATED = "escalated";
/** Failed code checks a small model gets before the ticket moves to a frontier model. */
export const CHECK_TRIES = 2;

/** Whether a configuration is a small model: tagged `small` on the Models page, or a model on a server you run (a local
 *  model) unless it's tagged `frontier`. */
export function isSmall(cfg: Pick<Config, "catalog">, route: Route | string): boolean {
  const r = typeof route === "string" ? parseRoute(route) : route;
  const key = routeText({ ...r, effort: null });
  const tags = cfg.catalog.models?.[key]?.tags ?? [];
  if (tags.includes("small")) return true;
  if (tags.includes("frontier")) return false;
  return modelInfo(r).custom;
}

/** The configuration a ticket's run used (its workers row), or null. */
export function routeOfRun(db: Db, id: string, epoch: number): string | null {
  return workers.get(db, { ticket: id, epoch })?.route ?? null;
}

// ------------------------------------------------------------------------------------------------- the plan

/** What a plan commits the change to, read from the planner's handoff (its `Files:` and `Lines:` lines). */
export type Spec = { text: string; files: string[]; lines: number | null; from: string };

/** A spec's `Files:` and `Lines:` lines, or null when it names no files. */
function parseSpec(text: string, from: string): Spec | null {
  const files = (/^\s*\**files:?\**:?\s*(.+)$/im.exec(text)?.[1] ?? "")
    .split(/[,\s]+/)
    .map((f) => f.replace(/^`|`$/g, "").trim())
    .filter(Boolean);
  if (!files.length) return null;
  const lines = Number(/^\s*\**lines:?\**:?\s*~?(\d+)/im.exec(text)?.[1] ?? NaN);
  return { text: text.trim(), files, lines: Number.isFinite(lines) && lines > 0 ? lines : null, from };
}

/** The ticket's plan: the handoff of the last finished plan ticket filed for it, else a spec written into its own
 *  brief (`Files:` and `Lines:` lines: the lead's, for a change too small to be worth a planning run), or null. */
export function specOf(db: Db, id: string): Spec | null {
  const row = latestPlan(db, `ticket:${id}`);
  if (row?.handoff?.trim())
    return { ...(parseSpec(row.handoff, row.id) ?? { files: [], lines: null }), text: row.handoff.trim(), from: row.id };
  const brief = tickets.get(db, id)?.brief ?? "";
  return parseSpec(brief, `${id}'s brief`);
}

/** Why the ticket's planner said it isn't work for a small model (its plan closed with `--outcome propose`), or null. */
export function planRefused(db: Db, id: string): string | null {
  const row = refusedPlan(db, `ticket:${id}`);
  return row ? `${row.id}: ${(row.handoff ?? "").trim().split("\n")[0]?.slice(0, 200) ?? ""}` : null;
}

/** Whether a ticket should be planned before a small model runs it: code that changes files, not yet planned or moved
 *  off small models, and no plan for it open. */
export function needsPlan(c: { db: Db; home: Home }, t: Ticket): boolean {
  if (!t.repo || t.labels.includes(ESCALATED) || t.labels.includes("planned")) return false;
  try {
    if (loadRole(c.home, t.role ?? "coder").readOnly) return false;
  } catch {
    return false;
  }
  if (specOf(c.db, t.id)) return false;
  return !openPlan(c.db, `ticket:${t.id}`);
}

/** Files the plan for `t`, which blocks it: a read-only pass on a frontier model. Returns the plan's id. */
export function filePlan(db: Db, t: Ticket): string {
  const p = createTicket(db, "radar", {
    title: `Plan: ${t.title}`.slice(0, 120),
    repo: t.repo as string,
    role: "planner",
    base: t.branch ?? t.base ?? undefined,
    priority: t.priority,
    labels: ["plan", `ticket:${t.id}`],
    status: "todo",
    brief: [
      `Plan ${t.id} ("${t.title}") for a small model to carry out. It runs on a small model next, which follows a spec well and judges scope poorly, so the spec makes every judgement call for it.`,
      "",
      `Its brief:\n${t.brief || "(none)"}`,
      t.acceptance.length ? `\nAcceptance:\n${t.acceptance.map((x) => `- ${x.text}`).join("\n")}` : "",
      t.handoff ? `\nIts latest handoff:\n${t.handoff}` : "",
    ].join("\n"),
  });
  relate(db, "radar", p.id, t.id, "blocks");
  event(db, "radar", "plan_filed", t.id, { plan: p.id });
  return p.id;
}

// ------------------------------------------------------------------------------------------------- the checks

const git = (cwd: string, ...args: string[]) => run("git", ["-C", cwd, ...args], { timeoutMs: 60_000 });

const inScope = (file: string, allowed: string[]) =>
  allowed.some(
    (a) =>
      a === file ||
      (a.endsWith("/") && file.startsWith(a)) ||
      (a.includes("*") &&
        new RegExp(
          `^${a
            .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
            .replace(/\*\*/g, "\u0000")
            .replace(/\*/g, "[^/]*")
            .replace(/\u0000/g, ".*")}$`,
        ).test(file)),
  );

/** What's wrong with a change before anyone reviews it, or nothing: commits off the ticket's branch, and, when it has
 *  a plan, files outside the plan or a change far bigger than planned. `base` is where the work starts. */
export function checkChange(cwd: string, t: Pick<Ticket, "branch">, base: string, spec: Spec | null): string[] {
  const out: string[] = [];
  const on = git(cwd, "symbolic-ref", "--quiet", "--short", "HEAD").stdout.trim();
  // A detached HEAD at the branch's own commit is the same work (the hub checks out a worker machine's branch so).
  const atBranch = () => {
    const head = git(cwd, "rev-parse", "HEAD").stdout.trim();
    return Boolean(head) && head === git(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${t.branch}`).stdout.trim();
  };
  if (t.branch && on !== t.branch && (on || !atBranch()))
    out.push(
      `your commits are on ${on ? `the branch ${on}` : "a detached HEAD"}, not this ticket's branch ${t.branch}: put them on ${t.branch} (git checkout ${t.branch} && git cherry-pick <commits>) and leave other branches alone`,
    );
  if (!spec) return out;
  const stat = git(cwd, "diff", "--numstat", `${base}..HEAD`)
    .stdout.split("\n")
    .filter(Boolean)
    .map((l) => l.split("\t"))
    .map(([a, d, f]) => ({ file: f as string, n: (Number(a) || 0) + (Number(d) || 0) }))
    .filter((x) => !excluded(x.file));
  if (spec.files.length) {
    const outside = stat.filter((x) => !inScope(x.file, spec.files)).map((x) => x.file);
    if (outside.length)
      out.push(
        `you changed files the plan (${spec.from}) doesn't name: ${outside.join(", ")}. Undo those changes; the plan lists ${spec.files.join(", ")}. If the plan can't work without them, hand back with --outcome propose and say why`,
      );
  }
  const total = stat.reduce((s, x) => s + x.n, 0);
  if (spec.lines && total > Math.max(spec.lines * 2, spec.lines + 30))
    out.push(
      `the change is ${total} lines; the plan (${spec.from}) expected about ${spec.lines}. Do only what the plan says: no new helpers, abstractions or refactors it doesn't name`,
    );
  return out;
}

// ------------------------------------------------------------------------------------------------- moving on

/** Moves a ticket off small models: it never runs on one again, and the conductor picks the role's first frontier
 *  configuration that can run (falling through holds as usual). Returns the line for its handoff. */
export function escalate(db: Db, id: string, from: string, why: string): string {
  const t = getTicket(db, id);
  if (!t || t.labels.includes(ESCALATED)) return "";
  patchTicket(
    db,
    "radar",
    id,
    { labels: [...t.labels, ESCALATED], ...(t.model && t.model === from ? { model: null } : {}) },
    { reason: `off small models: ${why}` },
  );
  event(db, "radar", "escalated", id, { from, why });
  return `## Moved to a frontier model\nThe last run was on a small model (${from}), and ${why}. The next run is on a frontier model: start from the branch as it is, and the plan if there is one.`;
}

/** What a worker on a small model is told, besides its role. */
export const SMALL_NOTE = [
  "You're running on a small model, so work to a checklist:",
  "1. Do exactly what the brief and the plan say: the files it names, nothing else. No new helpers, abstractions, refactors or renames it doesn't ask for.",
  "2. Make the smallest change that meets it, and the test that proves it.",
  "3. Commit only on this ticket's branch; never check out or commit to another branch.",
  "4. Run the tests for what you changed. When they pass, hand back at once with `radar done`.",
  "5. Stuck, or the plan looks wrong? Hand back with `--outcome propose` and say what's wrong. Don't improvise.",
].join("\n");
