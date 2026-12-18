// Work on small models (docs/plans/small-models.md). A small or local model is fine at bounded work and weak at
// judgement: staying in scope, picking the simple fix, handing back. So, for code on a small model:
//
//   1. A frontier model plans first: a read-only pass that writes the spec (the files, the change, the test, what's
//      out of scope, how big it should be). The small model only carries it out.
//   2. Code checks before any review: the commits are on the ticket's branch, and the change stays inside the spec's
//      files and near its size. A miss goes straight back with the reason; no model reads it.
//   3. It stops early: a run past its time limit, a second failed check, or one blocked review moves the ticket to a
//      frontier configuration instead of another round on the small one.
//
// The same machinery serves modules through two points: PREPARE_FIRST holds work back before it starts and prepares it
// (the fit module plans or splits work no configuration clears, with the plan filed by src/tasks/plans.ts), and MOVE_UP
// names other work that moves to a stronger configuration when it fails (the fit module's chunks).

import { type Db, event } from "../data/db.ts";
import { latestPlan, openPlan, refusedPlan } from "../data/queries/conductor.ts";
import { briefSetAt, proposalAcceptedAfter } from "../data/queries/tasks.ts";
import * as tickets from "../data/tables/tickets.ts";
import * as workers from "../data/tables/workers.ts";
import { ESCALATED, isSmall } from "../harness/pick.ts";
import { isScriptRoute, type Route, type RouteChoice, routeText } from "../harness/routes.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { point } from "../lib/modules.ts";
import { run } from "../lib/run.ts";
import { excluded } from "../review/gate.ts";
import { loadRole } from "../roles/roles.ts";
import { LOOP_DEFAULTS } from "../tasks/loop.ts";
import { filePlan } from "../tasks/plans.ts";
import { chooseRole } from "../tasks/stage-roles.ts";
import { STAGE } from "../tasks/stages.ts";
import { getTicket, patchTicket, type Ticket } from "../tasks/tickets.ts";

/** Failed code checks a small model gets before the ticket moves to a frontier model. */
export const CHECK_TRIES = LOOP_DEFAULTS.checks.tries;

/** The configuration a ticket's run used (its workers row), or null. */
export function routeOfRun(db: Db, id: string, epoch: number): string | null {
  return workers.get(db, { ticket: id, epoch })?.route ?? null;
}

/** What a plan commits the change to, read from the planner's handoff (its `Files:` and `Lines:` lines). */
/** A plan for a ticket. `superseded`: a proposal of the ticket's was accepted after the plan was written (the worker
 *  argued against the plan and won), so the change isn't held to its files and size. */
export type Spec = { text: string; files: string[]; lines: number | null; from: string; superseded?: true };

/** A path as a plan names one: a repo-relative file, a folder ending in `/`, or a glob. Prose words aren't paths. */
const isPath = (s: string) => /^[\w.@~+*-][\w./@~+*-]*$/.test(s) && (s.includes("/") || s.includes("*") || /\.\w+$/.test(s));

/** The paths in one entry of a file list: in each of its comma- or semicolon-separated parts, the backticked paths
 *  when it has any (a note beside them may name other files), else each bare word that's a path. */
function pathsIn(entry: string): string[] {
  return entry.split(/[,;]/).flatMap((part) => {
    const ticked = [...part.matchAll(/`([^`\n]+)`/g)].map((m) => (m[1] ?? "").trim()).filter(isPath);
    if (ticked.length) return ticked;
    return part
      .split(/\s+/)
      .map((w) => w.replace(/^[("'[]+|[)"'\]:.]+$/g, ""))
      .filter(isPath);
  });
}

/** A `Files` heading: `Files:`, `**Files:**`, `Files to change:`, `Files (repo-relative, one per line):` (its paths
 *  may follow on the same line), or a Markdown heading `## Files`. */
const FILES_LINE = /^[ \t]*(?:#{1,6}[ \t]+)?[*_]*files\b(?:\([^)\n]*\)|[^:\n(]){0,80}:[*_]*[ \t]*(.*)$/i;
const FILES_HEADING = /^[ \t]*#{1,6}[ \t]+files\b[^:\n]*$/i;
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(.*)$/;

/** The files a spec names: the paths on its `Files` heading's line, else those in the list under it (blank lines
 *  and an item's indented continuation lines are skipped; the first other line ends it). */
export function specFiles(text: string): string[] {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => FILES_LINE.test(l) || FILES_HEADING.test(l));
  if (at < 0) return [];
  const files = pathsIn(FILES_LINE.exec(lines[at] ?? "")?.[1] ?? "");
  if (files.length) return [...new Set(files)];
  let items = 0;
  for (const l of lines.slice(at + 1)) {
    const item = LIST_ITEM.exec(l);
    if (item) {
      items++;
      files.push(...pathsIn(item[1] ?? ""));
    } else if (l.trim() && !(items && /^[ \t]{2,}\S/.test(l))) break;
  }
  return [...new Set(files)];
}

/** A spec's `Files` and `Lines:` lines, or null when it names no files. */
function parseSpec(text: string, from: string): Spec | null {
  const files = specFiles(text);
  if (!files.length) return null;
  const lines = Number(/^\s*\**lines:?\**:?\s*~?(\d+)/im.exec(text)?.[1] ?? NaN);
  return { text: text.trim(), files, lines: Number.isFinite(lines) && lines > 0 ? lines : null, from };
}

/** The ticket's plan: the handoff of the last finished plan ticket filed for it, else a spec written into its own
 *  brief (`Files:` and `Lines:` lines: the lead's, for a change too small to be worth a planning run), or null. */
export function specOf(db: Db, id: string): Spec | null {
  const row = latestPlan(db, `ticket:${id}`);
  const spec = row?.handoff?.trim()
    ? { ...(parseSpec(row.handoff, row.id) ?? { files: [], lines: null }), text: row.handoff.trim(), from: row.id }
    : parseSpec(tickets.get(db, id)?.brief ?? "", `${id}'s brief`);
  if (!spec) return null;
  // A plan or brief written after the accepted proposal is the plan again.
  const written = row?.handoff?.trim() ? row.updated_at : briefSetAt(db, id);
  return proposalAcceptedAfter(db, id, written) !== null ? { ...spec, superseded: true } : spec;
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
    if (loadRole(c.home, chooseRole(c, { ticket: t, stage: STAGE.build }).role).readOnly) return false;
  } catch {
    return false;
  }
  if (specOf(c.db, t.id)) return false;
  return !openPlan(c.db, `ticket:${t.id}`);
}

const git = (cwd: string, ...args: string[]) => run("git", ["-C", cwd, ...args], { timeoutMs: 60_000 });

/** Whether `file` (a path from the repo's root) is one a plan names: the same file, a file under a folder it names
 *  (ending in `/`), or one its glob matches. A plan path with a folder in it may be written from a folder below the
 *  root (an app's own `src/`), so it also matches the end of the file's path at a folder boundary; a bare file name
 *  matches only at the root. */
export function inScope(file: string, allowed: string[]): boolean {
  const tails = file.split("/").map((_, i, parts) => parts.slice(i).join("/"));
  return allowed.some((raw) => {
    const a = raw.trim().replace(/^\.?\//, "");
    if (!a) return false;
    const glob = a.includes("*")
      ? new RegExp(
          `^${a
            .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
            .replace(/\*\*/g, "\u0000")
            .replace(/\*/g, "[^/]*")
            .replace(/\u0000/g, ".*")}$`,
        )
      : null;
    const at = a.replace(/\/$/, "").includes("/") ? tails : [file];
    return at.some((f) => f === a || (a.endsWith("/") && f.startsWith(a)) || Boolean(glob?.test(f)));
  });
}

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
  if (!spec || spec.superseded) return out;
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

/** Moves a ticket off small models: it never runs on one again, and the conductor picks the role's first frontier
 *  configuration that can run (falling through holds as usual). Work that moves up from a frontier configuration
 *  (MOVE_UP, `small: false`) is moved by the module that named it, which reads the `escalated` event. Returns the line
 *  for its handoff. */
export function escalate(db: Db, id: string, from: string, why: string, o: { small?: boolean } = {}): string {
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
  if (o.small === false)
    return `## Moved to a stronger model\nThe last run was on ${from}, and ${why}. The next run is on a stronger configuration: start from the branch as it is, and the plan if there is one.`;
  return `## Moved to a frontier model\nThe last run was on a small model (${from}), and ${why}. The next run is on a frontier model: start from the branch as it is, and the plan if there is one.`;
}

/** What a module that prepares work before it starts is given: the conductor's records and settings. */
export type PrepareCtx = { db: Db; cfg: Config; home: Home; log: Logger };
/** The configuration a run would start on, and the routing decision behind it (null for a script role). */
export type ChosenRun = { route: Route; choice: RouteChoice | null };

/** Modules that hold a ticket back from the configuration chosen for it, and prepare it instead (file research, a plan,
 *  a split; ask the person): given the ticket and the run it would start, `first` returns what it did, and the
 *  ticket doesn't start this tick, or null to let it start. The fit module holds work no configuration clears. */
export const PREPARE_FIRST = point<{ id: string; first: (c: PrepareCtx, t: Ticket, run: ChosenRun) => string | null }>("prepare-first");

/** Why `t` doesn't start on `run` this tick, having been prepared instead, or null: each module's PREPARE_FIRST in
 *  turn, then code on a small model (the `small` tag, or a model on a server you run) is planned first by a frontier
 *  model, and a plan that says the work isn't for a small model moves it off them. */
export function prepareFirst(c: PrepareCtx, t: Ticket, run: ChosenRun): string | null {
  if (isScriptRoute(run.route)) return null;
  for (const m of PREPARE_FIRST.list()) {
    try {
      const why = m.first(c, t, run);
      if (why) return why;
    } catch (e) {
      c.log.warn("conductor.prepare_failed", `${m.id} couldn't prepare ${t.id}: ${(e as Error).message}`, { task: t.id });
    }
  }
  if (!isSmall(c.cfg, run.route) || !t.repo) return null;
  const refused = planRefused(c.db, t.id);
  if (refused) {
    escalate(c.db, t.id, routeText(run.route), `its planner said it isn't work for a small model (${refused})`);
    return "moved off small models";
  }
  if (needsPlan(c, t)) return `would run on a small model (${routeText(run.route)}): planning it first in ${filePlan(c.db, t)}`;
  return null;
}

/** Modules that say a ticket moves to a stronger configuration when its work fails on `route` (a failed check, a
 *  blocked review), as work on a small model does: the fit module's chunks, spec'd to run on what clears them. */
export const MOVE_UP = point<{ id: string; movesUp: (db: Db, ticket: string, route: string) => boolean }>("move-up");

/** Whether work that fails on `route` moves `ticket` to a stronger configuration: a small model's always does, and so
 *  does work a module's MOVE_UP names. */
export function movesUp(c: { db: Db; cfg: Pick<Config, "catalog"> }, ticket: string, route: string): boolean {
  if (isSmall(c.cfg, route)) return true;
  return MOVE_UP.list().some((m) => {
    try {
      return m.movesUp(c.db, ticket, route);
    } catch {
      return false;
    }
  });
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
