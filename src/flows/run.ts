// Running workflows (docs/plans/workflow-language.md, "How a run moves"): a token interpreter over a document that
// never changes during the run. A node runs when the ports in its `after` satisfy its join; it ends by exactly one
// outcome, and that outcome's port carries a token to every node that names it, while its other ports carry a skip,
// so a join never waits on a path that wasn't taken. Each node's run is a row (wf_execs); the engine rebuilds where a
// run is from its rows every pass, so restarting Radar loses nothing. A scope runs its own graph once per instance (a
// loop's round, a group's one), and ends by its exits. A run ends when a token reaches one of its ends; an outcome that
// nothing follows, or a graph with nothing left to run and no end reached, stops it as stuck, and the lead hears it.

import { randomBytes } from "node:crypto";
import { type Actor, type Db, event, tx } from "../data/db.ts";
import { at, evaluate, renderTemplate, truthy } from "../lib/expr.ts";
import type { Home } from "../lib/home.ts";
import { nowMs } from "../lib/time.ts";
import { type Doc, findNode, type Node, splitPort, walk } from "../lib/workflow-doc.ts";
import { check, durationMs, errorsOf, MAX_STEPS, problemText } from "../nodes/check.ts";
import {
  type Ended,
  type ExecCtx,
  fits,
  isEnded,
  type NodeType,
  nodeType,
  outcomesOf,
  outputsOf,
  readNodeSources,
  type Started,
  TIMED_OUT,
} from "../nodes/types.ts";
import type { WorkerCtx } from "../tasks/finish.ts";
import type { LoopPlace } from "../tasks/loop.ts";
import { canQueue } from "../tasks/tickets.ts";
import type { ExecRow } from "./data/wf-execs.ts";
import * as execs from "./data/wf-execs.ts";
import type { RunRow } from "./data/wf-runs.ts";
import * as runs from "./data/wf-runs.ts";
import { checkCtx, FlowError, liveVersion, mayRun } from "./store.ts";
import { versionFor } from "./tries.ts";

export type RunInput = {
  title: string;
  brief?: string;
  repo?: string | null;
  stream?: string | null;
  input?: Record<string, unknown>;
  /** A version other than live: a dry look at a candidate, or a sub-workflow pinned to one. */
  version?: number;
  /** The trigger node that started it, with what it hands on and the ticket its event was about. */
  trigger?: { node: string; outputs: Record<string, unknown>; about?: string | null };
  /** The node run (core/workflow) that started it, in another run. */
  parent?: number;
  /** Started by Radar itself (a ticket's development loop), not by someone who may start runs. */
  system?: boolean;
};

/** The ways a run is told apart from its rows, for the engine and for `radar flow run`. */
export type Ctx = { db: Db; home: Home; wc?: WorkerCtx; place?: LoopPlace };

/** In a dry run, how a node ends instead of starting: null runs it for real. Keyed by the dry run's own database, so
 *  every run in it (a sub-workflow's too) is dry, whoever starts it. */
export type DryStub = (x: ExecCtx, t: NodeType, n: Node) => Ended | null;
const DRY = new WeakMap<Db, DryStub>();
export const setDry = (db: Db, stub: DryStub | null) => void (stub ? DRY.set(db, stub) : DRY.delete(db));

const RETENTION = "30d";
const MAX_PASSES = 200;
/** How many items a map runs at once when it doesn't say. */
export const MAP_CONCURRENCY = 4;

function newRunId(db: Db): string {
  for (;;) {
    const id = `wr-${randomBytes(4).readUInt32BE(0).toString(36).padStart(6, "0").slice(-6)}`;
    if (!runs.exists(db, { id })) return id;
  }
}

/** The values a run starts with: what was given, checked against the workflow's inputs, with their defaults. */
export function inputsFor(d: Doc, given: Record<string, unknown>): Record<string, unknown> {
  const have = d.inputs ?? {};
  const bad = [
    ...Object.keys(given)
      .filter((k) => !have[k])
      .map((k) => `it has no input ${k} (its inputs: ${Object.keys(have).join(", ") || "none"})`),
    ...Object.entries(have)
      .filter(([k, v]) => v.default === undefined && given[k] === undefined)
      .map(([k, v]) => `give input ${k}${v.about ? ` (${v.about})` : ""}`),
  ];
  if (bad.length) throw new FlowError(bad.join("; "));
  const typed = Object.fromEntries(Object.entries(given).map(([k, v]) => [k, asDeclared(k, v, have[k]?.type)]));
  return {
    ...Object.fromEntries(Object.entries(have).flatMap(([k, v]) => (v.default !== undefined ? [[k, v.default]] : []))),
    ...typed,
  };
}

/** A value given as text (`--input k=v`, a form field) read as its input's declared type; refused when it isn't one. */
function asDeclared(k: string, v: unknown, type: string | undefined): unknown {
  if (!type || typeof v !== "string" || type === "text" || type === "any") return v;
  let out: unknown = v;
  if (type === "bool") out = v === "true" ? true : v === "false" ? false : v;
  else if (type === "number") out = v.trim() === "" ? v : Number(v);
  else if (type === "json" || type.startsWith("list<")) {
    try {
      out = JSON.parse(v);
    } catch {
      out = type === "json" ? v : undefined;
    }
  }
  if (!fits(out, type)) throw new FlowError(`input ${k} is a ${type}, and ${JSON.stringify(v)} isn't one`);
  return out;
}

/** Starts a run of a workflow's live version (or `o.version`). A trigger's run starts at that trigger; one started by
 *  hand at its core/start node, which hands on the inputs. Only the lead and the person start runs. */
export function startRun(c: Ctx, actor: Actor, name: string, o: RunInput): RunRow {
  readNodeSources(c.home);
  const refused = o.system ? null : mayRun(actor);
  if (refused) throw new FlowError(refused);
  if (!canQueue(actor)) throw new FlowError("only the lead or the person queues work, and a workflow's nodes are work");
  const id = newRunId(c.db);
  // A run that names no version takes the live one, or a try's candidate for its share of runs; a candidate that
  // can't run as it is now (a plugin's node type gone) leaves the run on live.
  const tried = o.version === undefined ? versionFor(c.db, name, id) : null;
  const candidate = tried !== null ? liveVersion(c.db, name, tried) : null;
  const v =
    o.version !== undefined
      ? liveVersion(c.db, name, o.version)
      : candidate && !errorsOf(check(candidate.doc, checkCtx(c.db, c.home, name))).length
        ? candidate
        : liveVersion(c.db, name);
  if (!v) throw new FlowError(`no workflow ${name}${o.version !== undefined ? ` at version ${o.version}` : ""} (radar flow)`);
  const d = v.doc;
  if (!o.title.trim()) throw new FlowError('a run needs a title: what it\'s for (--title "…")');
  const bad = errorsOf(check(d, checkCtx(c.db, c.home, name)));
  if (bad.length) throw new FlowError(`${name} v${v.version} can't run as it is now:\n${problemText(bad)}`);
  const input = inputsFor(d, o.input ?? {});
  const triggers = Object.entries(d.nodes).filter(([, n]) => nodeType(n.type)?.trigger);
  let trigger = o.trigger ?? null;
  if (!trigger && triggers.length) {
    const manual = triggers.find(([, n]) => nodeType(n.type)?.trigger?.manual);
    if (!manual)
      throw new FlowError(
        `${name} starts from its triggers (${triggers.map(([id]) => id).join(", ")}), not by hand: add a core/start node to start it by hand`,
      );
    trigger = { node: manual[0], outputs: input };
  }
  return tx(c.db, () => {
    runs.insert(c.db, {
      id,
      workflow: name,
      version: v.version,
      doc: d,
      parent: o.parent ?? null,
      title: o.title.trim(),
      brief: o.brief ?? "",
      repo: o.repo ?? null,
      stream: o.stream ?? null,
      by: actor,
      status: "running",
      input,
      trigger: o.trigger?.node ?? null,
      steps: 0,
      started_at: nowMs(),
    });
    event(c.db, actor, "flow_started", null, {
      run: id,
      flow: name,
      version: v.version,
      title: o.title.trim(),
      ...(o.parent ? { parent: o.parent } : {}),
      ...(o.trigger ? { trigger: o.trigger.node } : {}),
    });
    const now = nowMs();
    for (const [nid, n] of triggers) {
      const fired = trigger?.node === nid;
      execs.insert(c.db, {
        run: id,
        node: nid,
        scope: "",
        type: n.type,
        status: fired ? "ended" : "skipped",
        ...(fired ? { outcome: "fired", outputs: trigger?.outputs ?? {} } : {}),
        ...(fired && trigger?.about ? { job: { about: trigger.about } } : {}),
        started_at: now,
        ended_at: now,
      });
    }
    const run = runs.get(c.db, id) as RunRow;
    advanceRun(c, run);
    return runs.get(c.db, id) as RunRow;
  });
}

// ---- where a run is, from its rows ----

/** The graph a scope instance runs: the run's own at "", or a scope node's (`build-loop#2` is build-loop's). */
function graphAt(d: Doc, scope: string): { nodes: Record<string, Node>; exits: Record<string, string[]>; owner: string | null } {
  if (!scope) return { nodes: d.nodes, exits: d.ends, owner: null };
  const last = scope.split("/").at(-1) as string;
  const owner = last.slice(0, last.lastIndexOf("#"));
  const n = findNode(d, owner)?.node;
  return { nodes: n?.nodes ?? {}, exits: n?.exits ?? {}, owner };
}

const instanceOf = (e: ExecRow): string => [e.scope, `${e.node}#${Number(e.job.iteration ?? 1)}`].filter(Boolean).join("/");

/** The instances a running scope node has now: a group's or loop's current round, or each item a map is on. */
const instancesOf = (e: ExecRow): string[] =>
  e.job.map === true
    ? ((e.job.active as number[] | undefined) ?? []).map((i) => [e.scope, `${e.node}#${i + 1}`].filter(Boolean).join("/"))
    : [instanceOf(e)];

/** The running scope node a scope instance belongs to. */
const ownerOf = (rows: ExecRow[], scope: string): ExecRow | undefined =>
  rows.find((r) => r.status === "running" && r.job.scope === true && instancesOf(r).includes(scope));

/** The latest row of a node in a scope instance. */
const latest = (rows: ExecRow[], node: string, scope: string): ExecRow | undefined =>
  rows.filter((r) => r.node === node && r.scope === scope).at(-1);

type PortState = "token" | "skip" | "pending";

function portState(rows: ExecRow[], port: string, scope: string): PortState {
  const sp = splitPort(port);
  if (!sp) return "skip";
  const r = latest(rows, sp.node, scope);
  if (!r || r.status === "running") return "pending";
  if (r.status === "ended") return r.outcome === sp.port ? "token" : "skip";
  return "skip";
}

/** Whether a node in a scope instance should run now, be skipped, or wait. */
function readiness(n: Node, rows: ExecRow[], scope: string): "run" | "skip" | "wait" {
  const after = n.after ?? [];
  if (!after.length) return "run";
  const states = after.map((p) => portState(rows, p, scope));
  const join = n.join ?? "any";
  if (typeof join === "object") {
    // The nth token starts it; it's skipped once too few ports are left to reach n. Tokens after the nth find it run.
    const tokens = states.filter((s) => s === "token").length;
    if (tokens >= join.n) return "run";
    return tokens + states.filter((s) => s === "pending").length < join.n ? "skip" : "wait";
  }
  if (join === "any") {
    if (states.includes("token")) return "run";
    return states.every((s) => s === "skip") ? "skip" : "wait";
  }
  if (states.includes("pending")) return "wait";
  return states.includes("token") ? "run" : "skip";
}

/** The scope instances a run is in now: its own, and each running scope node's current round. */
function instances(rows: ExecRow[]): string[] {
  return ["", ...rows.filter((r) => r.status === "running" && r.job.scope === true).flatMap(instancesOf)];
}

/** Whether a scope instance is under another (or is it). */
const within = (scope: string, of: string): boolean => of === "" || scope === of || scope.startsWith(`${of}/`);

// ---- values ----

/** Reads a path in a run, from a node in scope instance `scope`: an input, the run, the loop's round, or a node's
 *  output (its latest run in this instance or one around it, else its latest anywhere in the run). */
export function lookupIn(run: RunRow, rows: ExecRow[], scope: string, now: number) {
  return (path: string[]): unknown => {
    const [head, ...rest] = path as [string, ...string[]];
    if (head === "input") return at(run.input, rest);
    if (head === "run")
      return at(
        {
          title: run.title,
          brief: run.brief,
          id: run.id,
          repo: run.repo,
          stream: run.stream,
          workflow: run.workflow,
          version: run.version,
        },
        rest,
      );
    if (head === "now") return now;
    if (head === "loop") {
      const loop = scope.split("/").at(-1);
      return at({ iteration: loop ? Number(loop.slice(loop.lastIndexOf("#") + 1)) : 0 }, rest);
    }
    if (head === "item" || head === "map") {
      // The innermost map instance this scope is in: its item, read again from what the map was given.
      const segs = scope ? scope.split("/") : [];
      for (let k = segs.length - 1; k >= 0; k--) {
        const seg = segs[k] as string;
        const owner = findNode(run.doc, seg.slice(0, seg.lastIndexOf("#")))?.node;
        if (!owner || nodeType(owner.type)?.scope !== "map") continue;
        const index = Number(seg.slice(seg.lastIndexOf("#") + 1));
        if (head === "map") return at({ index }, rest);
        const items = itemsOf(owner, lookupIn(run, rows, segs.slice(0, k).join("/"), now));
        return at(items?.[index - 1], rest);
      }
      return undefined;
    }
    const ended = rows.filter((r) => r.node === head && r.status === "ended");
    const near = ended.filter((r) => within(scope, r.scope) || r.scope.startsWith(scope)).at(-1) ?? ended.at(-1);
    if (!near) return undefined;
    return at({ ...near.outputs, outcome: near.outcome }, rest);
  };
}

/** The list a map node runs over, resolved as its inputs are; null when it isn't a list. */
function itemsOf(n: Node, lookup: (p: string[]) => unknown): unknown[] | null {
  const v = resolveInputs(n, lookup).values.items;
  return Array.isArray(v) ? v : null;
}

/** What a node's inputs are, resolved; and where each came from (what its row keeps). */
function resolveInputs(
  n: Node,
  lookup: (p: string[]) => unknown,
): { values: Record<string, unknown>; refs: Record<string, unknown>; missing: string[] } {
  const values: Record<string, unknown> = {};
  const refs: Record<string, unknown> = {};
  const missing: string[] = [];
  for (const [k, b] of Object.entries(n.inputs ?? {})) {
    if ("from" in b) {
      refs[k] = { from: b.from };
      const v = lookup(b.from.split("."));
      if (v === undefined) missing.push(b.from);
      else values[k] = v;
    } else if ("value" in b) {
      refs[k] = { value: b.value };
      values[k] = b.value;
    } else if ("expr" in b) {
      refs[k] = { expr: b.expr };
      values[k] = evaluate(b.expr, lookup);
    } else if ("template" in b) {
      refs[k] = { template: b.template };
      const r = renderTemplate(b.template, lookup);
      missing.push(...r.missing);
      values[k] = r.text;
    }
  }
  return { values, refs, missing };
}

/** A node's params with its template params filled in. */
function resolveParams(t: NodeType, n: Node, lookup: (p: string[]) => unknown): { params: Record<string, unknown>; missing: string[] } {
  const params = { ...(n.params ?? {}) };
  const missing: string[] = [];
  for (const k of t.templates ?? []) {
    const v = params[k];
    if (typeof v !== "string") continue;
    const r = renderTemplate(v, lookup);
    missing.push(...r.missing);
    params[k] = r.text;
  }
  return { params, missing };
}

/** What the nodes before handed on, in words: the handoffs of the runs whose outcomes started this one. */
function handedOnTo(n: Node, rows: ExecRow[], scope: string, run: RunRow): string {
  const from = (n.after ?? [])
    .filter((p) => portState(rows, p, scope) === "token")
    .map((p) => latest(rows, splitPort(p)?.node ?? "", scope))
    .filter((r): r is ExecRow => Boolean(r?.handoff));
  const text = from.map((r) => (from.length > 1 ? `From ${r.node}:\n\n${r.handoff}` : (r.handoff as string))).join("\n\n");
  if (text) return text;
  const before = rows.filter((r) => r.status === "ended" && r.handoff).at(-1);
  return before?.handoff ?? run.brief;
}

// ---- moving ----

function ctxFor(
  c: Ctx,
  run: RunRow,
  e: ExecRow,
  def: Node,
  params: Record<string, unknown>,
  inputs: Record<string, unknown>,
  handedOn: string,
): ExecCtx {
  const now = nowMs();
  return {
    db: c.db,
    home: c.home,
    actor: run.by as Actor,
    run: {
      id: run.id,
      started: run.started_at,
      workflow: run.workflow,
      version: run.version,
      title: run.title,
      brief: run.brief,
      repo: run.repo,
      stream: run.stream,
    },
    node: { id: e.node, type: e.type, scope: e.scope, attempt: e.attempt, exec: e.id, title: def.title ?? e.node },
    def,
    params,
    inputs,
    handedOn,
    now,
    lookup: lookupIn(run, execs.ofRun(c.db, run.id), e.scope, now),
    ...(c.wc ? { wc: c.wc } : {}),
    ...(c.place ? { place: c.place } : {}),
  };
}

/** Stops a run as stuck: nothing more moves until it's resumed, and the lead hears why. */
function stuck(c: Ctx, run: RunRow, why: string, node?: string): void {
  runs.patch(c.db, run.id, { status: "stuck", why, stuck_at: node ?? null, ended_at: nowMs() });
  run.status = "stuck";
  event(c.db, run.by, "flow_stuck", null, {
    run: run.id,
    flow: run.workflow,
    title: run.title,
    why,
    ...(node ? { node } : {}),
    ...(run.parent ? { parent: run.parent } : {}),
  });
}

/** Counts a node's run against the run's steps, and its top run's; false, with the run stuck, past either. */
function spend(c: Ctx, run: RunRow, node: string): boolean {
  const own = run.doc.limits?.steps ?? MAX_STEPS;
  if (run.steps >= own) {
    stuck(c, run, `it ran ${run.steps} nodes, its most (limits.steps ${own}): ${node} would be the next`, node);
    return false;
  }
  run.steps += 1;
  runs.patch(c.db, run.id, { steps: run.steps });
  for (let up = parentRun(c.db, run); up; up = parentRun(c.db, up)) {
    const most = up.doc.limits?.steps ?? MAX_STEPS;
    if (up.steps >= most) {
      stuck(c, run, `its top run ${up.id} ran ${up.steps} nodes in all, its most: ${node} would be the next`, node);
      return false;
    }
    runs.patch(c.db, up.id, { steps: up.steps + 1 });
  }
  return true;
}

export function parentRun(db: Db, run: RunRow): RunRow | null {
  const e = run.parent ? execs.get(db, run.parent) : undefined;
  return e ? (runs.get(db, e.run) ?? null) : null;
}

/** Starts a node in a scope instance (or skips it): resolves its inputs and params, and runs its type's start. */
function startNode(c: Ctx, run: RunRow, rows: ExecRow[], id: string, n: Node, scope: string, attempt = 1): void {
  const t = nodeType(n.type);
  if (!t) {
    stuck(c, run, `${id}'s type ${n.type} isn't installed`, id);
    return;
  }
  if (!spend(c, run, id)) return;
  const now = nowMs();
  const lookup = lookupIn(run, rows, scope, now);
  let resolved: ReturnType<typeof resolveInputs>;
  let ps: ReturnType<typeof resolveParams>;
  try {
    resolved = resolveInputs(n, lookup);
    ps = resolveParams(t, n, lookup);
  } catch (e) {
    stuck(c, run, `${id}: ${(e as Error).message}`, id);
    return;
  }
  const missing = [...resolved.missing, ...ps.missing];
  if (missing.length) {
    stuck(c, run, `${id}: ${[...new Set(missing)].join(", ")} has no value`, id);
    return;
  }
  let job: Record<string, unknown> = t.scope ? { scope: true, iteration: 1 } : {};
  if (t.scope === "map") {
    // Only how many items there are is kept: each instance reads its item again from what the map was given.
    const items = resolved.values.items;
    if (!Array.isArray(items)) {
      stuck(c, run, `${id}: items is ${JSON.stringify(items)?.slice(0, 120)}, not a list`, id);
      return;
    }
    const most = Math.min(items.length, Number(ps.params.concurrency ?? MAP_CONCURRENCY));
    job = { scope: true, map: true, total: items.length, next: most, active: [...Array(most).keys()], ended: {} };
  }
  const eid = execs.insert(c.db, {
    run: run.id,
    node: id,
    scope,
    attempt,
    type: n.type,
    status: "running",
    inputs: resolved.refs,
    job,
    started_at: now,
  });
  event(c.db, run.by, "flow_step", null, { run: run.id, step: id, ...(scope ? { scope } : {}), ...(attempt > 1 ? { attempt } : {}) });
  if (t.scope === "map" && job.total === 0)
    endNode(c, run, execs.get(c.db, eid) as ExecRow, n, { outcome: "done", outputs: { results: [], failed: 0 } });
  if (t.scope) return;
  const e = execs.get(c.db, eid) as ExecRow;
  const dry = DRY.get(c.db);
  if (!t.start && !dry) {
    endNode(c, run, e, n, { outcome: "done" });
    return;
  }
  try {
    const x = ctxFor(c, run, e, n, ps.params, resolved.values, handedOnTo(n, rows, scope, run));
    const r = dry?.(x, t, n) ?? (t.start ? t.start(x) : { outcome: "done" });
    if (isEnded(r)) endNode(c, run, e, n, r);
    else execs.patch(c.db, eid, { job: r.job });
  } catch (err) {
    execs.patch(c.db, eid, { status: "ended", outcome: "failed", error: (err as Error).message, ended_at: nowMs() });
    stuck(c, run, `${id} couldn't start: ${(err as Error).message}`, id);
  }
}

/** Ends a node by an outcome: keeps its outputs, checks its contract, retries it when its policy says, and stops the
 *  run as stuck when nothing follows that outcome. */
function endNode(c: Ctx, run: RunRow, e: ExecRow, n: Node, r: Ended): void {
  const t = nodeType(n.type);
  const outputs = r.outputs ?? {};
  const failed: string[] = [];
  for (const [k, expr] of Object.entries(n.contract ?? {})) {
    try {
      if (!truthy(evaluate(expr, (p) => (p[0] === "value" ? at(outputs[k], p.slice(1)) : at(outputs, p))))) failed.push(k);
    } catch {
      failed.push(k);
    }
  }
  execs.patch(c.db, e.id, {
    status: "ended",
    outcome: r.outcome,
    outputs,
    ...(r.handoff !== undefined ? { handoff: r.handoff } : {}),
    ...(r.error !== undefined ? { error: r.error } : {}),
    ...(Object.keys(n.contract ?? {}).length ? { contract: failed } : {}),
    ended_at: nowMs(),
  });
  event(c.db, run.by, "flow_node_ended", null, { run: run.id, node: e.node, outcome: r.outcome, ...(e.scope ? { scope: e.scope } : {}) });
  const errors = t
    ? outcomesOf(t, n, { doc: run.doc })
        .filter((o) => o.error)
        .map((o) => o.name)
    : [];
  const retry = n.policy?.retry;
  if (retry && (retry.on ?? errors).includes(r.outcome) && e.attempt <= retry.max) {
    const rows = execs.ofRun(c.db, run.id);
    event(c.db, run.by, "flow_retried", null, { run: run.id, node: e.node, on: r.outcome, attempt: e.attempt + 1 });
    startNode(c, run, rows, e.node, n, e.scope, e.attempt + 1);
    return;
  }
  const g = graphAt(run.doc, e.scope);
  const port = `${e.node}.${r.outcome}`;
  const followed = Object.values(g.nodes).some((x) => x.after?.includes(port)) || Object.values(g.exits).some((ps) => ps.includes(port));
  if (!followed) stuck(c, run, `${e.node} ended by ${r.outcome}${r.error ? ` (${r.error})` : ""}, and nothing follows that`, e.node);
}

/** Cancels a node's run, and everything under it when it's a scope. `leave`: leave its work (a ticket) as it is. */
function cancelExec(c: Ctx, run: RunRow, e: ExecRow, why: string, leave = false): void {
  if (e.status !== "running") return;
  const n = findNode(run.doc, e.node)?.node;
  if (e.job.scope === true) {
    for (const inner of instancesOf(e))
      for (const x of execs.runningOf(c.db, run.id).filter((x) => within(x.scope, inner))) cancelExec(c, run, x, why, leave);
  } else {
    const t = n ? nodeType(n.type) : null;
    try {
      if (t?.cancel && n) t.cancel(ctxFor(c, run, e, n, n.params ?? {}, {}, ""), e.job, why, { leave });
    } catch (err) {
      event(c.db, run.by, "flow_cancel_failed", null, { run: run.id, node: e.node, why: (err as Error).message });
    }
  }
  execs.patch(c.db, e.id, { status: "cancelled", error: why, ended_at: nowMs() });
}

/** Ends a scope node's current instance by one of its exits: a loop's `again` starts its next round, or ends it by
 *  `limit` past its max. */
function endScope(c: Ctx, run: RunRow, e: ExecRow, n: Node, exit: string): void {
  const inner = instanceOf(e);
  const winner = reachedBy(execs.ofRun(c.db, run.id), n.exits?.[exit] ?? [], inner);
  for (const x of execs.runningOf(c.db, run.id).filter((x) => within(x.scope, inner))) cancelExec(c, run, x, `${e.node} ended by ${exit}`);
  if (exit === "again") {
    const round = Number(e.job.iteration ?? 1);
    const max = Number(n.params?.max ?? 1);
    if (round < max) {
      execs.patch(c.db, e.id, { job: { ...e.job, iteration: round + 1 } });
      event(c.db, run.by, "flow_loop", null, { run: run.id, node: e.node, round: round + 1 });
      return;
    }
    endNode(c, run, e, n, { outcome: "limit", outputs: { rounds: round } });
    return;
  }
  endNode(c, run, e, n, { outcome: exit, outputs: { rounds: Number(e.job.iteration ?? 1), ...(winner ? { winner: winner.node } : {}) } });
}

/** The row whose outcome reached one of `ports` in a scope instance: what ended it. */
function reachedBy(rows: ExecRow[], ports: string[], scope: string): ExecRow | undefined {
  const port = ports.find((p) => portState(rows, p, scope) === "token");
  const sp = port ? splitPort(port) : null;
  return sp ? latest(rows, sp.node, scope) : undefined;
}

/** Ends one item of a map by its graph's exit (done or failed): starts the next item while there are any, and ends the
 *  map once every item has, or as failed as soon as more items failed than it allows. */
function endMapItem(c: Ctx, run: RunRow, e: ExecRow, n: Node, scope: string, exit: string): void {
  const rows = execs.ofRun(c.db, run.id);
  const by = reachedBy(rows, n.exits?.[exit] ?? [], scope);
  for (const x of execs.runningOf(c.db, run.id).filter((x) => within(x.scope, scope))) cancelExec(c, run, x, `its item ended by ${exit}`);
  const index = Number(scope.slice(scope.lastIndexOf("#") + 1)) - 1;
  type ItemsEnded = Record<string, { exit: string; node: string | null }>;
  const ended: ItemsEnded = { ...(e.job.ended as ItemsEnded), [index]: { exit, node: by?.node ?? null } };
  let active = (e.job.active as number[]).filter((i) => i !== index);
  let next = Number(e.job.next);
  const total = Number(e.job.total);
  const failed = Object.values(ended).filter((x) => x.exit === "failed").length;
  const results = () =>
    Object.entries(ended)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([i, x]) => {
        const inner = [e.scope, `${e.node}#${Number(i) + 1}`].filter(Boolean).join("/");
        const row = x.node ? latest(execs.ofRun(c.db, run.id), x.node, inner) : undefined;
        return { index: Number(i) + 1, exit: x.exit, ...(row?.outputs ?? {}) };
      });
  event(c.db, run.by, "flow_map_item", null, { run: run.id, node: e.node, item: index + 1, exit });
  if (failed > Number(n.params?.failures ?? 0)) {
    execs.patch(c.db, e.id, { job: { ...e.job, ended, active: [] } });
    const fresh = execs.get(c.db, e.id) as ExecRow;
    for (const i of active) {
      const inner = [e.scope, `${e.node}#${i + 1}`].filter(Boolean).join("/");
      for (const x of execs.runningOf(c.db, run.id).filter((x) => within(x.scope, inner))) cancelExec(c, run, x, `${e.node} failed`);
    }
    endNode(c, run, fresh, n, { outcome: "failed", outputs: { results: results(), failed } });
    return;
  }
  const most = Number(n.params?.concurrency ?? MAP_CONCURRENCY);
  while (active.length < most && next < total) active = [...active, next++];
  execs.patch(c.db, e.id, { job: { ...e.job, ended, active, next } });
  if (!active.length) endNode(c, run, execs.get(c.db, e.id) as ExecRow, n, { outcome: "done", outputs: { results: results(), failed } });
}

function endRun(c: Ctx, run: RunRow, end: string): void {
  for (const x of execs.runningOf(c.db, run.id)) cancelExec(c, run, x, `the run ended at ${end}`);
  const at = nowMs();
  const sensitive = hasSensitive(run.doc);
  runs.patch(c.db, run.id, {
    status: "ended",
    ended_by: end,
    ended_at: at,
    ...(sensitive ? { forget_at: at + (durationMs(run.doc.limits?.retention ?? RETENTION) ?? 0) } : {}),
  });
  run.status = "ended";
  event(c.db, run.by, "flow_ended", null, {
    run: run.id,
    flow: run.workflow,
    title: run.title,
    exit: end,
    ...(run.parent ? { parent: run.parent } : {}),
  });
}

/** Moves one run as far as it goes now; true when anything changed. */
export function advanceRun(c: Ctx, run: RunRow): boolean {
  let changed = false;
  for (let pass = 0; pass < MAX_PASSES && run.status === "running"; pass++) {
    if (!step(c, run)) break;
    changed = true;
  }
  return changed;
}

/** One pass over a run: poll what's running, end scopes and the run that reached an exit, start what's ready. */
function step(c: Ctx, run: RunRow): boolean {
  const now = nowMs();
  let rows = execs.ofRun(c.db, run.id);
  // What's running: past its timeout, or done now.
  for (const e of rows.filter((r) => r.status === "running" && r.job.scope !== true)) {
    const n = findNode(run.doc, e.node)?.node;
    const t = n ? nodeType(n.type) : null;
    if (!n || !t) continue;
    const limit = n.policy?.timeout ?? t.timeout;
    const ms = limit ? durationMs(limit) : null;
    if (ms !== null && now - e.started_at >= ms) {
      cancelExec(c, run, e, `it ran past its timeout (${limit})`);
      execs.patch(c.db, e.id, { status: "ended", outcome: TIMED_OUT, error: `it ran past its timeout (${limit})` });
      endAfter(c, run, e, n, TIMED_OUT);
      return true;
    }
    if (!t.poll) continue;
    let r: Ended | Started | null;
    try {
      r = t.poll(ctxFor(c, run, e, n, n.params ?? {}, {}, ""), e.job);
    } catch (err) {
      stuck(c, run, `${e.node} couldn't be read: ${(err as Error).message}`, e.node);
      return true;
    }
    if (r && !isEnded(r)) {
      execs.patch(c.db, e.id, { job: r.job });
      continue;
    }
    if (r) {
      endNode(c, run, e, n, r);
      return true;
    }
  }
  // Each scope instance, innermost first: an exit reached, a node ready or skipped, or nothing left.
  for (const scope of instances(rows).reverse()) {
    rows = execs.ofRun(c.db, run.id);
    const g = graphAt(run.doc, scope);
    const exit = Object.entries(g.exits).find(([, ports]) => ports.some((p) => portState(rows, p, scope) === "token"));
    if (exit) {
      if (!scope) endRun(c, run, exit[0]);
      else {
        const owner = ownerOf(rows, scope) as ExecRow;
        const node = findNode(run.doc, owner.node)?.node as Node;
        if (owner.job.map === true) endMapItem(c, run, owner, node, scope, exit[0]);
        else endScope(c, run, owner, node, exit[0]);
      }
      return true;
    }
    for (const [id, n] of Object.entries(g.nodes)) {
      if (latest(rows, id, scope)) continue;
      const r = readiness(n, rows, scope);
      if (r === "wait") continue;
      if (r === "skip") {
        execs.insert(c.db, { run: run.id, node: id, scope, type: n.type, status: "skipped", started_at: now, ended_at: now });
        return true;
      }
      startNode(c, run, rows, id, n, scope);
      return true;
    }
    const busy = rows.some((r) => r.status === "running" && within(r.scope, scope));
    if (!busy) {
      const what = scope ? `${g.owner}'s graph` : "the workflow";
      const last = rows.filter((r) => r.status === "ended" && r.scope === scope).at(-1);
      stuck(
        c,
        run,
        `nothing is left to run in ${what} and no ${scope ? "exit" : "end"} was reached${last ? ` (last: ${last.node} ended by ${last.outcome})` : ""}`,
      );
      return true;
    }
  }
  return false;
}

/** After a node ended by timing out: retry or route, as endNode does for any outcome. */
function endAfter(c: Ctx, run: RunRow, e: ExecRow, n: Node, outcome: string): void {
  const fresh = execs.get(c.db, e.id) as ExecRow;
  execs.patch(c.db, e.id, { status: "running" });
  endNode(c, run, fresh, n, { outcome, error: fresh.error ?? undefined });
}

/** Moves every running run on; returns how many moved. */
export function advanceAll(c: Ctx, o: { skip?: (run: RunRow) => boolean } = {}): number {
  readNodeSources(c.home);
  let moved = 0;
  for (let pass = 0; pass < 5; pass++) {
    let any = false;
    for (const run of runs.running(c.db)) if (!o.skip?.(run) && advanceRun(c, run)) any = true;
    if (!any) break;
    moved++;
  }
  return moved;
}

/** Stops a run and every run under it. Their tickets are left as they are; questions are withdrawn. */
export function stopRun(c: Ctx, actor: Actor, id: string, why: string): RunRow {
  const refused = mayRun(actor);
  if (refused) throw new FlowError(refused);
  if (!why.trim()) throw new FlowError('say why (--why "…")');
  const run = runs.get(c.db, id);
  if (!run) throw new FlowError(`no run ${id} (radar flow runs)`);
  if (run.status !== "running" && run.status !== "stuck")
    throw new FlowError(`${id} isn't running: it ${run.status === "ended" ? `ended at ${run.ended_by}` : `is ${run.status}`}`);
  tx(c.db, () => stopTree(c, actor, run, why.trim()));
  return runs.get(c.db, id) as RunRow;
}

/** Stops a run and every run under it, as stopRun does, without its checks: for a node whose run moved on. */
export const stopUnder = (c: Ctx, actor: Actor, run: RunRow, why: string): void => stopTree(c, actor, run, why);

function stopTree(c: Ctx, actor: Actor, run: RunRow, why: string): void {
  for (const e of execs.runningOf(c.db, run.id)) {
    const child = runs.childOf(c.db, e.id);
    if (child && (child.status === "running" || child.status === "stuck")) stopTree(c, actor, child, why);
    cancelExec(c, run, e, why, true);
  }
  runs.patch(c.db, run.id, { status: "stopped", why, ended_at: nowMs() });
  event(c.db, actor, "flow_stopped", null, { run: run.id, flow: run.workflow, why });
}

/** Starts a stuck run again, once what was wrong is fixed. With `at`, that node runs again in the scope it last ran
 *  in; with `latest`, the run moves to its workflow's live version first (node ids keep their meaning across
 *  versions, so where it is still holds). */
export function resumeRun(c: Ctx, actor: Actor, id: string, o: { at?: string; latest?: boolean; why: string }): RunRow {
  const refused = mayRun(actor);
  if (refused) throw new FlowError(refused);
  if (!o.why.trim()) throw new FlowError('say why (--why "…"): what was fixed');
  const run = runs.get(c.db, id);
  if (!run) throw new FlowError(`no run ${id} (radar flow runs)`);
  if (run.status !== "stuck")
    throw new FlowError(`${id} isn't stuck: it ${run.status === "ended" ? `ended at ${run.ended_by}` : `is ${run.status}`}`);
  const v = o.latest ? liveVersion(c.db, run.workflow) : null;
  if (o.latest && !v) throw new FlowError(`${run.workflow} was removed: there's no live version to move to`);
  const d = v?.doc ?? run.doc;
  const rows = execs.ofRun(c.db, run.id);
  const again = o.at ?? run.stuck_at ?? rows.filter((r) => r.status === "ended" && r.outcome).at(-1)?.node;
  if (o.at && !findNode(d, o.at)) throw new FlowError(`${run.workflow} has no node ${o.at}`);
  return tx(c.db, () => {
    runs.patch(c.db, run.id, {
      status: "running",
      why: null,
      stuck_at: null,
      ended_at: null,
      steps: 0,
      ...(v ? { doc: v.doc, version: v.version } : {}),
    });
    event(c.db, actor, "flow_resumed", null, {
      run: run.id,
      flow: run.workflow,
      at: again ?? null,
      why: o.why.trim(),
      ...(v ? { version: v.version } : {}),
    });
    const fresh = runs.get(c.db, run.id) as RunRow;
    const last = again ? rows.filter((r) => r.node === again).at(-1) : undefined;
    const node = again ? findNode(d, again)?.node : undefined;
    // The node it stuck at runs again, unless what it ended by is followed now (a change made since, with --latest).
    const g = last ? graphAt(d, last.scope) : null;
    const port = last ? `${last.node}.${last.outcome}` : "";
    const followed = Boolean(
      g &&
        last?.outcome &&
        (Object.values(g.nodes).some((x) => x.after?.includes(port)) || Object.values(g.exits).some((ps) => ps.includes(port))),
    );
    if (last && node && (o.at || (last.status === "ended" && !followed)))
      startNode(c, fresh, execs.ofRun(c.db, run.id), again as string, node, last.scope, last.attempt + 1);
    advanceRun(c, runs.get(c.db, run.id) as RunRow);
    return runs.get(c.db, run.id) as RunRow;
  });
}

// ---- forgetting what's sensitive ----

/** Whether a document has any value it keeps only for its retention: a sensitive input or output. */
export function hasSensitive(d: Doc): boolean {
  if (Object.values(d.inputs ?? {}).some((i) => i.sensitive)) return true;
  return walk(d.nodes).some((x) => {
    const t = nodeType(x.node.type);
    return t ? outputsOf(t, x.node).some((o) => o.sensitive) : false;
  });
}

/** Forgets the sensitive values of every run past its retention: its sensitive inputs and outputs become "(forgotten)";
 *  its rows and their numbers stay. Returns how many runs it forgot. */
export function forgetSensitive(db: Db): number {
  const due = runs.dueToForget(db, nowMs());
  for (const run of due)
    tx(db, () => {
      const gone = "(forgotten)";
      const input = Object.fromEntries(Object.entries(run.input).map(([k, v]) => [k, run.doc.inputs?.[k]?.sensitive ? gone : v]));
      runs.patch(db, run.id, { input, forgotten: 1 });
      for (const e of execs.ofRun(db, run.id)) {
        const n = findNode(run.doc, e.node)?.node;
        const t = n ? nodeType(n.type) : null;
        if (!n || !t) continue;
        const secret = outputsOf(t, n)
          .filter((o) => o.sensitive)
          .map((o) => o.name);
        if (!secret.length || !secret.some((k) => k in e.outputs)) continue;
        execs.patch(db, e.id, {
          outputs: Object.fromEntries(Object.entries(e.outputs).map(([k, v]) => [k, secret.includes(k) ? gone : v])),
        });
      }
      event(db, "conductor", "flow_forgot", null, { run: run.id, flow: run.workflow });
    });
  return due.length;
}

/** Where a run is: the node runs still going, and the ends it can reach. */
export function runNow(db: Db, run: RunRow): { running: ExecRow[]; rows: ExecRow[] } {
  const rows = execs.ofRun(db, run.id);
  return { running: rows.filter((r) => r.status === "running"), rows };
}
