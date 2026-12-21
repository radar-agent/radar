// Workflows as saved (docs/plans/workflow-language.md, "Writing"): every version of every workflow, kept with who made
// it, why, and what it should do; the `live` alias names the version new runs take. Every save is checked whole
// (src/nodes/check.ts) and refused with its problems, however it was written (a whole document or operations), and a
// save that drops nodes the live version has must name them (`removes`), so nothing is lost by accident.
//
// Who may change one: the person, always; the lead, by the autonomy ceiling of General (workflows belong to no
// stream): at 3 (plan) and above it changes params, titles, timeouts and an agent node's role; at 4 (drive) the
// structure too (nodes, what starts each, ends). Below that it asks the person. A workflow the person locked is theirs
// alone, at any level. Only the lead and the person start runs.

import { type Actor, type Db, event, tx } from "../data/db.ts";
import { isPerson } from "../lib/actor.ts";
import { loadConfig } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { nowMs } from "../lib/time.ts";
import { type Doc, DocError, type Problem, parseDoc, shapeOf, walk } from "../lib/workflow-doc.ts";
import { check, errorsOf, problemText } from "../nodes/check.ts";
import { applyOps, diffDocs, type Op, removedBy } from "../nodes/ops.ts";
import type { CheckCtx } from "../nodes/types.ts";
import { streamAutonomy } from "../tasks/autonomy.ts";
import { isLead } from "../tasks/tickets.ts";
import * as locks from "./data/flow-locks.ts";
import * as aliases from "./data/wf-aliases.ts";
import * as tries from "./data/wf-tries.ts";
import type { VersionRow } from "./data/wf-versions.ts";
import * as versions from "./data/wf-versions.ts";

export class FlowError extends Error {
  override name = "FlowError";
}

export const NAME = /^[a-z][a-z0-9-]{0,39}$/;
export const LIVE = "live";

/** The autonomy at which the lead changes a workflow's params, and its structure. */
export const PARAMS_LEVEL = 3;
export const STRUCTURE_LEVEL = 4;

export type Saved = {
  name: string;
  version: number;
  doc: Doc;
  by: string;
  at: number;
  why: string;
  hypothesis: string | null;
  parent: number | null;
};

const saved = (v: VersionRow): Saved | null => (v.doc ? { ...v, doc: v.doc } : null);

/** Moves `live` to a version. A try under way ends with it: as promoted when its candidate goes live, else as
 *  replaced, since what it was compared with is no longer what runs. */
export function setLive(db: Db, actor: Actor, name: string, version: number, why: string): void {
  aliases.set(db, { name, alias: LIVE, version, by: changedBy(actor), at: nowMs() });
  const t = tries.open(db, name);
  if (t && t.against !== version) endTry(db, name, t.version === version ? "promoted" : "replaced", why);
}

/** Ends a workflow's open try, if it has one. */
export function endTry(db: Db, name: string, ended: tries.TryEnd, why: string): tries.TryRow | null {
  const t = tries.open(db, name);
  if (!t) return null;
  tries.end(db, t.id, { ended_at: nowMs(), ended, ended_why: why });
  event(db, "radar", "flow_try_ended", null, { flow: name, try: t.id, version: t.version, against: t.against, ended, why });
  return { ...t, ended_at: nowMs(), ended, ended_why: why };
}

/** A workflow's live version (or the version asked for); null when there's none, or it was removed. */
export function liveVersion(db: Db, name: string, version?: number): Saved | null {
  if (version !== undefined) {
    const v = versions.get(db, name, version);
    return v ? saved(v) : null;
  }
  const a = aliases.get(db, name, LIVE);
  if (a) {
    const v = versions.get(db, name, a.version);
    if (v) return saved(v);
  }
  return null;
}

/** Every workflow there is, live or not (a removed one is left out): its live version and its newest. */
export function listWorkflows(db: Db): { name: string; live: Saved | null; latest: Saved }[] {
  return versions.names(db).flatMap((name) => {
    const latest = versions.latest(db, name);
    if (!latest?.doc) return [];
    return [{ name, live: liveVersion(db, name), latest: saved(latest) as Saved }];
  });
}

export const historyOf = (db: Db, name: string): VersionRow[] => versions.of(db, name);
export const isLocked = (db: Db, name: string): boolean => Boolean(locks.get(db, name));

/** What the checker gets: the records, and every other workflow's live document. */
export const checkCtx = (db: Db, home: Home, name?: string): Omit<CheckCtx, "doc"> => ({
  ...(name ? { name } : {}),
  db,
  home,
  workflow: (n) => liveVersion(db, n)?.doc ?? null,
});

/** Checks a document as `name` would be saved: every problem, errors first. */
export const checkDoc = (db: Db, home: Home, name: string, d: Doc): Problem[] => check(d, checkCtx(db, home, name));

/** Who may start and stop runs: the person and the lead. */
export function mayRun(actor: Actor): string | null {
  if (isPerson(actor) || isLead(actor)) return null;
  return "workflows are the lead's and the person's to start and stop: say what should run, and why, in your handoff";
}

/** The parts of a workflow that make its structure: its nodes, what starts each and how, what they read and declare,
 *  its ends and inputs. Params, titles, policies, contracts, its goal, limits and layout aren't. */
export function structureOf(d: Doc): string {
  return JSON.stringify({
    inputs: Object.keys(d.inputs ?? {}).sort(),
    ends: d.ends,
    nodes: walk(d.nodes).map(({ id, node: n, scope }) => ({
      id,
      scope,
      type: n.type,
      after: n.after ?? [],
      join: n.join ?? "any",
      inputs: n.inputs ?? {},
      outputs: n.outputs ?? {},
      outcomes: n.outcomes ?? [],
      exits: n.exits ?? null,
    })),
  });
}

/** Who a change is recorded as: the lead's own, however its command was run (`human:<you> via lead` included), is
 *  `agent:lead`, so its history and every check that asks whether the person made it read it as the lead's. */
export const changedBy = (actor: Actor): Actor => (isLead(actor) && !isPerson(actor) ? "agent:lead" : actor);

/** Whether `actor` may change `name` from `before` to `after` (null: removing it), making it what new runs take; null
 *  when they may, else why not. The lead is held to General's ceiling, which only the person sets: levels above 3
 *  can't be set yet, so the ceiling is how the person lets it change a workflow's structure. */
export function mayChange(db: Db, home: Home, actor: Actor, name: string, before: Doc | null, after: Doc | null): string | null {
  if (isPerson(actor)) return null;
  if (!isLead(actor)) return "workflows are the lead's and the person's to change: say what you'd change, and why, in your handoff";
  if (isLocked(db, name)) return `${name} is locked: only the person changes it (they unlock it with radar flow unlock ${name})`;
  const ceiling = streamAutonomy(db, loadConfig(home), null).max;
  const how = `save it as a draft (--draft) and ask the person to promote it (radar ask, with radar flow promote ${name} <version> as the recommended option)`;
  const structural = !before || !after || structureOf(before) !== structureOf(after);
  if (structural && ceiling < STRUCTURE_LEVEL)
    return `changing ${name}'s structure (its nodes, what starts each, its ends) takes General's ceiling at ${STRUCTURE_LEVEL} (drive), which only the person sets, and it's ${ceiling}: ${how}`;
  if (ceiling < PARAMS_LEVEL)
    return `changing ${name} takes General's ceiling at ${PARAMS_LEVEL} (plan), which only the person sets, and it's ${ceiling}: ${how}`;
  return null;
}

/** Whether `actor` may save a draft of `name`: a draft runs nothing until it's promoted or tried, so the lead may draft
 *  any change to a workflow that isn't locked, and making it live is what's held to General's level. */
export function mayDraft(db: Db, actor: Actor, name: string): string | null {
  if (isPerson(actor)) return null;
  if (!isLead(actor)) return "workflows are the lead's and the person's to change: say what you'd change, and why, in your handoff";
  if (isLocked(db, name)) return `${name} is locked: only the person changes it (they unlock it with radar flow unlock ${name})`;
  return null;
}

export type SaveOptions = {
  why: string;
  /** What the change should do to the workflow's numbers. */
  hypothesis?: string;
  /** Node ids this change drops on purpose; a save that drops others is refused. */
  removes?: string[];
  /** The version this change was made from: refused when the newest is another (someone changed it meanwhile). */
  base?: number;
  /** Save it without making it live: `radar flow promote` does that later. */
  draft?: boolean;
};

/** A save: its version, whether it went live, the version new runs take now, and what changed, read back from the
 *  stored version against the one it was made from. */
export type SaveResult = { version: number; live: boolean; liveNow: number | null; warnings: Problem[]; changes: string[] };

/** Saves a new version of `name`: checked whole, refused with every error; with what changed and the warnings. */
export function saveWorkflow(db: Db, home: Home, actor: Actor, name: string, input: unknown, o: SaveOptions): SaveResult {
  if (!NAME.test(name)) throw new FlowError(`a workflow's name is lowercase words and dashes, at most 40 characters (not ${name})`);
  if (!o.why?.trim()) throw new FlowError('say why (--why "…"): it is kept with the version');
  const d = typeof input === "string" ? parseDoc(input) : shapeOf(structuredClone(input));
  const latest = versions.latest(db, name);
  if (o.base !== undefined && latest && latest.version !== o.base)
    throw new FlowError(
      `${name} changed since version ${o.base}: it's at ${latest.version} now (by ${latest.by}: ${latest.why}). Read it again (radar flow show ${name} --version ${latest.version}), make your change on that, and save it with --base ${latest.version}`,
    );
  const live = liveVersion(db, name);
  const before = live?.doc ?? (latest?.doc ? latest.doc : null);
  const refused = o.draft ? mayDraft(db, actor, name) : mayChange(db, home, actor, name, before, d);
  if (refused) throw new FlowError(refused);
  const problems = checkDoc(db, home, name, d);
  const errors = errorsOf(problems);
  if (errors.length) throw new DocError(`${name} wasn't saved:\n${problemText(errors)}`, errors);
  const dropped = removedBy(before, d).filter((id) => !(o.removes ?? []).includes(id));
  if (dropped.length)
    throw new FlowError(
      `this change drops ${dropped.join(", ")}, which ${live ? `the live version (${live.version})` : "the newest version"} has. If you mean to, say so: --removes ${dropped.join(",")}`,
    );
  const version = (latest?.version ?? 0) + 1;
  const changes = diffDocs(before, d);
  tx(db, () => {
    versions.insert(db, {
      name,
      version,
      doc: d,
      by: changedBy(actor),
      at: nowMs(),
      why: o.why.trim(),
      hypothesis: o.hypothesis?.trim() || null,
      parent: live?.version ?? latest?.version ?? null,
    });
    if (!o.draft) setLive(db, actor, name, version, o.why.trim());
    event(db, actor, "flow_changed", null, {
      name,
      version,
      why: o.why.trim(),
      live: !o.draft,
      changes,
      ...(o.hypothesis ? { hypothesis: o.hypothesis.trim() } : {}),
    });
  });
  const stored = liveVersion(db, name, version)?.doc;
  return {
    version,
    live: !o.draft,
    liveNow: liveVersion(db, name)?.version ?? null,
    warnings: problems.filter((p) => p.level === "warning"),
    changes: stored ? diffDocs(before, stored) : changes,
  };
}

/** Changes the live version (or the newest, when none is live) by operations, and saves the result as a new version.
 *  A node removed by a `remove` operation counts as named. */
export function editWorkflow(db: Db, home: Home, actor: Actor, name: string, ops: Op[], o: SaveOptions): SaveResult & { did: string[] } {
  const from =
    liveVersion(db, name) ??
    (() => {
      const l = versions.latest(db, name);
      return l ? saved(l) : null;
    })();
  if (!from) throw new FlowError(`no workflow ${name} (radar flow)`);
  const { doc, did } = applyOps(from.doc, ops);
  if (!diffDocs(from.doc, doc).length)
    throw new FlowError(
      `these operations change nothing in ${name} v${from.version}, so nothing was saved:\n${did.map((x) => `  ${x}`).join("\n")}`,
    );
  // Only a `remove` operation drops nodes (with what's inside them), and it names them by being written.
  const removes = [...(o.removes ?? []), ...(ops.some((x) => x.op === "remove") ? removedBy(from.doc, doc) : [])];
  return { ...saveWorkflow(db, home, actor, name, doc, { ...o, removes, base: o.base ?? versions.latest(db, name)?.version }), did };
}

/** Makes `version` the live one. */
export function promote(db: Db, home: Home, actor: Actor, name: string, version: number, why: string): Saved {
  if (!why.trim()) throw new FlowError('say why (--why "…")');
  const v = liveVersion(db, name, version);
  if (!v) throw new FlowError(`${name} has no version ${version} (radar flow history ${name})`);
  const live = liveVersion(db, name);
  if (live?.version === version) throw new FlowError(`${name} v${version} is live already`);
  const refused = mayChange(db, home, actor, name, live?.doc ?? null, v.doc);
  if (refused) throw new FlowError(refused);
  const bad = errorsOf(checkDoc(db, home, name, v.doc));
  if (bad.length) throw new DocError(`${name} v${version} can't go live as it is now:\n${problemText(bad)}`, bad);
  tx(db, () => {
    setLive(db, actor, name, version, why.trim());
    event(db, actor, "flow_promoted", null, { name, version, was: live?.version ?? null, why: why.trim() });
  });
  return v;
}

/** Puts the version the live one was made from back live. */
export function rollback(db: Db, home: Home, actor: Actor, name: string, why: string): Saved {
  const live = liveVersion(db, name);
  if (!live) throw new FlowError(`${name} has no live version to roll back`);
  if (live.parent === null) throw new FlowError(`${name} v${live.version} is its first version: there's nothing to roll back to`);
  return promote(db, home, actor, name, live.parent, why);
}

/** Saves an old version's document again, as a new version (live unless a draft). */
export function restore(db: Db, home: Home, actor: Actor, name: string, version: number, o: SaveOptions): SaveResult {
  const v = liveVersion(db, name, version);
  if (!v) throw new FlowError(`${name} has no version ${version} (radar flow history ${name})`);
  const live = liveVersion(db, name);
  return saveWorkflow(db, home, actor, name, v.doc, { ...o, removes: [...(o.removes ?? []), ...removedBy(live?.doc ?? null, v.doc)] });
}

/** Removes a workflow: a last version with no document. Its runs go on; triggers stop. */
export function removeWorkflow(db: Db, home: Home, actor: Actor, name: string, why: string): void {
  if (!why.trim()) throw new FlowError('say why (--why "…")');
  const latest = versions.latest(db, name);
  if (!latest?.doc) throw new FlowError(`no workflow ${name} (radar flow)`);
  const refused = mayChange(db, home, actor, name, liveVersion(db, name)?.doc ?? latest.doc, null);
  if (refused) throw new FlowError(refused);
  tx(db, () => {
    versions.insert(db, { name, version: latest.version + 1, doc: null, by: actor, at: nowMs(), why: why.trim(), parent: latest.version });
    aliases.remove(db, name, LIVE);
    endTry(db, name, "replaced", "the workflow was removed");
    event(db, actor, "flow_removed", null, { name, version: latest.version + 1, why: why.trim() });
  });
}

/** Locks or unlocks a workflow: the person's alone. */
export function setLocked(db: Db, actor: Actor, name: string, locked: boolean): void {
  if (!isPerson(actor)) throw new FlowError("locking a workflow is the person's: tell them what you'd lock, and why");
  if (!versions.latest(db, name)?.doc) throw new FlowError(`no workflow ${name} (radar flow)`);
  if (locked === isLocked(db, name)) throw new FlowError(`${name} is ${locked ? "locked" : "unlocked"} already`);
  tx(db, () => {
    if (locked) locks.insert(db, { name, by: actor, at: nowMs() });
    else locks.remove(db, name);
    event(db, actor, locked ? "flow_locked" : "flow_unlocked", null, { name });
  });
}
