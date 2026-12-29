// The catalog of node types and value types (docs/plans/workflow-language.md, "Node types: the catalog"). Every kind of
// node a workflow can use is a node type in NODE_TYPES, added by the core's modules and by plugins from their
// register(); every kind of value a port carries is a value type in VALUE_TYPES. Nothing here knows any one type: the
// checker reads a type's manifest, and the engine calls its start, poll and cancel. A node pins its type's major
// version (`core/agent@1`); every major still installed stays runnable, so a running workflow never changes under it.

import type { TSchema } from "typebox";
import { Value } from "typebox/value";
import type { Actor, Db } from "../data/db.ts";
import type { Home } from "../lib/home.ts";
import { point } from "../lib/modules.ts";
import type { Doc, Node, Problem } from "../lib/workflow-doc.ts";
import type { WorkerCtx } from "../tasks/finish.ts";
import type { LoopPlace } from "../tasks/loop.ts";

/** The version of this contract a node type is written against, apart from Radar's own. */
export const NODE_API = 1;

/** What running a node may do outside the run: nothing (pure), read records, write them, reach outside Radar, or spend
 *  money or model tokens. Decides dry runs, replays and approvals. */
export type Effect = "pure" | "reads" | "writes" | "external" | "spends";

/** A named, typed input or output. */
export type PortSpec = { name: string; type: string; about: string; required?: boolean; sensitive?: boolean; fields?: string[] };

/** A way a node can end. An error outcome is one a run shouldn't leave unhandled. */
export type OutcomeSpec = { name: string; about: string; error?: boolean };

/** What the checker gives a type's own checks: the document, and Radar's records when it has them. */
export type CheckCtx = {
  doc: Doc;
  /** The workflow's name, when it has one. */
  name?: string;
  db?: Db;
  home?: Home;
  /** Another workflow's live document, by name (`core/workflow` reads the ends of the one it runs). */
  workflow?: (name: string) => Doc | null;
};

/** What a node's run gets: its run, itself, its params and its inputs, resolved. */
export type ExecCtx = {
  db: Db;
  home: Home;
  /** Who started the run: its tickets are filed, and its questions asked, as them. */
  actor: Actor;
  run: {
    id: string;
    /** When it started (milliseconds). */
    started: number;
    workflow: string;
    version: number;
    title: string;
    brief: string;
    repo: string | null;
    stream: string | null;
  };
  node: { id: string; type: string; scope: string; attempt: number; exec: number; title: string };
  /** The node as written. */
  def: Node;
  params: Record<string, unknown>;
  inputs: Record<string, unknown>;
  /** What the step before handed on, in words, for an agent's brief. */
  handedOn: string;
  /** Reads a path in the run as this node sees it (`triage.severity`, `input.repo`, `run.title`). */
  lookup: (path: string[]) => unknown;
  now: number;
  /** The conductor's, when the engine runs inside it: lets a node stop a running worker. */
  wc?: WorkerCtx;
  /** A gated hand-back being settled now, when the engine runs inside one (the development loop's nodes act on it). */
  place?: LoopPlace;
};

/** A node that ended: by which outcome, with what outputs, what it hands on in words, and what it cost. */
export type Ended = { outcome: string; outputs?: Record<string, unknown>; handoff?: string; error?: string };

/** A node that started work that goes on: what to poll later (a ticket, a question, a run, a time). */
export type Started = { job: Record<string, unknown> };

export type Result = Ended | Started;

export const isEnded = (r: Result): r is Ended => "outcome" in r;

/** What a trigger type is asked each pass: its node, its params, and what it kept from last time. */
export type TriggerCtx = {
  db: Db;
  workflow: string;
  node: string;
  params: Record<string, unknown>;
  state: Record<string, unknown>;
  now: number;
};

/** A trigger's answer: the runs to start (each with its trigger's outputs and a title), and what to keep for next time. */
export type Fired = {
  /** `about`: the ticket the event was about, when it was about one. */
  runs: { outputs: Record<string, unknown>; title: string; why: string; about?: string | null }[];
  state: Record<string, unknown>;
};

export type NodeType = {
  /** `<namespace>/<name>`: `core/agent`, `intercom/reply`. */
  id: string;
  /** Its major version: a node pins `<id>@<version>`. */
  version: number;
  api: number;
  /** For grouping and drawing, never for dispatch: trigger, action, agent, script, wait, control, scope, human, sub-workflow, … */
  kind: string;
  title: string;
  /** What it does, in a sentence. */
  summary: string;
  category: string;
  keywords?: string[];
  /** When to use it, and when not, for whoever builds a workflow. */
  use: string;
  avoid?: string;
  /** Complete nodes, ready to copy. */
  examples: { about: string; node: Node }[];
  /** Its settings, as JSON Schema (TypeBox). */
  params: TSchema;
  /** The text params that are templates (`{node.output}`, `{run.title}`): checked on save, filled in when it runs. */
  templates?: string[];
  /** The expressions its params hold (a switch's cases, a wait's match), each by its path under the node's params:
   *  checked on save as an input's expression is; the type evaluates them with `lookup` when it runs. */
  exprs?: (n: Node) => { path: string; expr: string }[];
  /** Roots its own templates and expressions read besides the run's (`event` for an event trigger's filter). */
  roots?: string[];
  inputs?: PortSpec[] | ((n: Node) => PortSpec[]);
  outputs?: PortSpec[] | ((n: Node) => PortSpec[]);
  /** What its nodes declare themselves: outputs (an agent's values), outcomes (an agent's results). */
  declares?: { outputs?: boolean; outcomes?: boolean };
  outcomes: OutcomeSpec[] | ((n: Node, c: CheckCtx) => OutcomeSpec[]);
  effects: Effect[];
  idempotent?: boolean;
  /** Its timeout when a node doesn't give one. */
  timeout?: string;
  /** A scope holds a graph of its own (`nodes`) and ends by its `exits`; a loop runs it again on `again`. */
  scope?: "group" | "loop" | "map";
  /** A trigger starts runs: `manual` only by hand or another workflow; `fire` is asked each pass, and `single` keeps
   *  it to one run at a time. One that fires takes `max` in its params, its most runs a day (10 when it doesn't say). */
  trigger?: { manual?: boolean; single?: boolean; fire?: (c: TriggerCtx) => Fired };
  /** Its own checks on one node, beyond its params' schema; paths are under the node's own. */
  validate?: (n: Node, c: CheckCtx) => Omit<Problem, "path">[] | Problem[];
  start?: (x: ExecCtx) => Result;
  /** Asked each pass while it runs: how it ended, its job changed (still waiting, from a new place), or null. */
  poll?: (x: ExecCtx, job: Record<string, unknown>) => Ended | Started | null;
  /** Stops its work, when the run moves on without it or is stopped. `leave`: the run was stopped by hand, so work that
   *  belongs to someone (a ticket) is left as it is; only what's the run's own (a question, a sub-run) is withdrawn. */
  cancel?: (x: ExecCtx, job: Record<string, unknown>, why: string, o?: { leave?: boolean }) => void;
  /** From each older major to this one, applied when a new version of a workflow is saved. */
  migrate?: Record<number, (n: Node) => Node>;
  deprecated?: string;
  replacedBy?: string;
};

export const NODE_TYPES = point<NodeType>("node-types");

/** Node types read when they're asked for, for a home: a plugin's nodes, from its manifest. */
export const NODE_SOURCES = point<(home: Home) => NodeType[]>("node-sources");

/** What the sources offered, for the home they were last read for. */
let sourced: { root: string; at: number; types: NodeType[] } | null = null;
const SOURCES_FOR_MS = 30_000;

/** Reads the node types NODE_SOURCES offer for `home` (at most every 30 seconds, or at once for another home or with
 *  `fresh`); the catalog includes them until the next read. Whoever checks or runs a workflow calls it first. */
export function readNodeSources(home: Home, o: { fresh?: boolean } = {}): void {
  const now = performance.now();
  if (!o.fresh && sourced?.root === home.root && now - sourced.at < SOURCES_FOR_MS) return;
  const types: NodeType[] = [];
  for (const f of NODE_SOURCES.list())
    try {
      types.push(...f(home));
    } catch {
      /* a source that can't be read offers nothing: its nodes show as not installed */
    }
  sourced = { root: home.root, at: now, types };
}

const allTypes = (): NodeType[] => [...NODE_TYPES.list(), ...(sourced?.types ?? [])];

/** A kind of value a port carries. A domain type has a JSON Schema; `sensitive` makes every port of it sensitive. */
export type ValueType = { id: string; about: string; schema?: TSchema; sensitive?: boolean };

export const VALUE_TYPES = point<ValueType>("value-types");

/** The value types every workflow has. */
export const BASE_VALUE_TYPES: ValueType[] = [
  { id: "any", about: "any value" },
  { id: "text", about: "text" },
  { id: "number", about: "a number" },
  { id: "bool", about: "true or false" },
  { id: "list", about: "a list of text" },
  { id: "json", about: "any JSON value: an object, a list, text, a number" },
];

/** `core/agent@1` split; null when it isn't one. */
export function parseTypeRef(ref: string): { id: string; version: number } | null {
  const m = /^([a-z0-9-]+\/[a-z0-9-]+(?:\/[a-z0-9-]+)?)@(\d+)$/.exec(ref);
  return m ? { id: m[1] as string, version: Number(m[2]) } : null;
}

export const typeRef = (t: Pick<NodeType, "id" | "version">) => `${t.id}@${t.version}`;

/** Every node type installed, the newest major of each first. */
export const nodeTypes = (): NodeType[] => allTypes().sort((a, b) => a.id.localeCompare(b.id) || b.version - a.version);

/** The type a node names, or null when it isn't installed. */
export function nodeType(ref: string): NodeType | null {
  const r = parseTypeRef(ref);
  if (!r) return null;
  return allTypes().find((t) => t.id === r.id && t.version === r.version) ?? null;
}

/** The newest installed major of a type id. */
export const newestType = (id: string): NodeType | null =>
  allTypes()
    .filter((t) => t.id === id)
    .sort((a, b) => b.version - a.version)[0] ?? null;

export const valueTypes = (): ValueType[] => [...BASE_VALUE_TYPES, ...VALUE_TYPES.list()];
/** A list's item type: `list<number>` is number, `list` (a list of text) is text; null when it isn't a list. */
export function itemType(id: string): string | null {
  if (id === "list") return "text";
  const m = /^list<(.+)>$/.exec(id);
  return m ? (m[1] as string) : null;
}

/** A value type by its id: a registered one, or a list of one (`list<number>`, `list<list<text>>`). */
export const valueType = (id: string): ValueType | null => {
  const item = id === "list" ? null : itemType(id);
  if (item !== null) {
    const of = valueType(item);
    return of ? { id, about: `a list of ${of.about}`, ...(of.sensitive ? { sensitive: true } : {}) } : null;
  }
  return valueTypes().find((v) => v.id === id) ?? null;
};

/** Whether a value of type `from` may go where `to` is wanted: the same type, `any` either side, anything into `json`,
 *  numbers and true-or-false into text, text into a list (one item), and a list into a list whose items take its own. */
export function assignable(from: string, to: string): boolean {
  if (from === to || from === "any" || to === "any" || to === "json") return true;
  if (to === "text" && (from === "number" || from === "bool")) return true;
  const want = itemType(to);
  if (want === null) return false;
  const have = itemType(from);
  if (have !== null) return assignable(have, want);
  return from === "text" && want === "text";
}

/** Whether a value is of a value type, as it runs: what a node that computes a value of a declared type checks. */
export function fits(value: unknown, type: string): boolean {
  if (type === "any" || type === "json") return value !== undefined;
  if (type === "text") return typeof value === "string";
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  if (type === "bool") return typeof value === "boolean";
  const item = itemType(type);
  if (item !== null) return Array.isArray(value) && value.every((v) => fits(v, item));
  const t = valueType(type);
  return t?.schema ? Value.Check(t.schema, value) : value !== undefined;
}

/** A type's ports or outcomes for one node: its fixed list, or what its function says for this node. */
export const portsOf = (t: NodeType, which: "inputs" | "outputs", n: Node): PortSpec[] => {
  const v = t[which];
  return typeof v === "function" ? v(n) : (v ?? []);
};

export const outcomesOf = (t: NodeType, n: Node, c: CheckCtx): OutcomeSpec[] => {
  const own = typeof t.outcomes === "function" ? t.outcomes(n, c) : t.outcomes;
  const declared = t.declares?.outcomes ? (n.outcomes ?? []).map((o) => ({ name: o, about: "declared by the node" })) : [];
  const timed = n.policy?.timeout || t.timeout ? [{ name: TIMED_OUT, about: "it ran past its timeout", error: true }] : [];
  const all = [...own, ...declared, ...timed];
  return all.filter((o, i) => all.findIndex((x) => x.name === o.name) === i);
};

/** The outputs a node has: its type's, and those it declares when its type lets it. */
export const outputsOf = (t: NodeType, n: Node): PortSpec[] => [
  ...portsOf(t, "outputs", n),
  ...(t.declares?.outputs
    ? Object.entries(n.outputs ?? {}).map(([name, d]) => ({
        name,
        type: d.type,
        about: d.about ?? "declared by the node",
        ...(d.sensitive ? { sensitive: true } : {}),
        ...(d.fields?.length ? { fields: d.fields } : {}),
      }))
    : []),
];

/** The outcome a node ends by when it runs past its timeout. */
export const TIMED_OUT = "timed-out";
