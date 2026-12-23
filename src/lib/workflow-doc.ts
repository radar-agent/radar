// The workflow document, format `workflow/1` (docs/plans/workflow-language.md, "The document"): a goal, inputs, and a
// graph of nodes keyed by id, each a node type from the catalog (types.ts) with its params, its inputs bound to other
// nodes' outputs, literals, expressions or templates, and `after`: the outcome ports whose tokens start it. Every edge
// is stored once, on the node it leads to. Cycles only repeat inside a loop scope. Within `workflow/1` the format only
// gains optional fields; a reader keeps fields it doesn't know, so a newer document survives an older editor.

import { type Static, type TSchema, Type } from "typebox";
import { Value } from "typebox/value";

export const FORMAT = "workflow/1";

/** Where an input's value comes from: another node's output (`from`), a literal (`value`), an expression (`expr`) or a
 *  template (`template`, text with `{paths}`). */
export const Binding = Type.Union([
  Type.Object({ from: Type.String() }, { additionalProperties: true }),
  Type.Object({ value: Type.Unknown() }, { additionalProperties: true }),
  Type.Object({ expr: Type.String() }, { additionalProperties: true }),
  Type.Object({ template: Type.String() }, { additionalProperties: true }),
]);
export type Binding = { from: string } | { value: unknown } | { expr: string } | { template: string };

/** An output a node declares (for a type whose outputs its nodes declare, as an agent's are). */
export const PortDecl = Type.Object(
  {
    type: Type.String(),
    about: Type.Optional(Type.String()),
    /** Customer data or anything from outside the team: kept only for the workflow's retention, shown only to the person. */
    sensitive: Type.Optional(Type.Boolean()),
    /** For a json value or a list of them: the fields each object has, which later nodes read (`{item.title}`). */
    fields: Type.Optional(Type.Array(Type.String())),
  },
  { additionalProperties: true },
);
export type PortDecl = Static<typeof PortDecl>;

export const Policy = Type.Object(
  {
    /** How long it may run before it ends by `timed-out`: `30m`, `6h`, `2d`, `1w`. */
    timeout: Type.Optional(Type.String()),
    /** Runs it again, as a new attempt, when it ends by one of `on` (default: its error outcomes), at most `max` times. */
    retry: Type.Optional(
      Type.Object({ max: Type.Integer(), on: Type.Optional(Type.Array(Type.String())) }, { additionalProperties: true }),
    ),
  },
  { additionalProperties: true },
);
export type Policy = Static<typeof Policy>;

export type Node = {
  type: string;
  title?: string;
  params?: Record<string, unknown>;
  inputs?: Record<string, Binding>;
  outputs?: Record<string, PortDecl>;
  outcomes?: string[];
  after?: string[];
  /** When it starts: on any token (`any`), when every port is decided (`all`), or on the `n`th token (`{ "n": 2 }`). */
  join?: "any" | "all" | { n: number };
  policy?: Policy;
  contract?: Record<string, string>;
  /** A scope's own graph. */
  nodes?: Record<string, Node>;
  /** A scope's outcomes, each with the inner outcome ports that end it so (a loop's `again` starts its next round). */
  exits?: Record<string, string[]>;
  ext?: Record<string, unknown>;
  [k: string]: unknown;
};

/** The fields a node has. Anything else on a node is a mistake the checker names (a node's own data goes in `ext`). */
export const NODE_FIELDS = [
  "type",
  "title",
  "params",
  "inputs",
  "outputs",
  "outcomes",
  "after",
  "join",
  "policy",
  "contract",
  "nodes",
  "exits",
  "ext",
] as const;

/** One node's own shape; a scope's inner nodes are checked one by one (shapeOf), each with this. */
const NodeSchema: TSchema = Type.Object(
  {
    type: Type.String(),
    title: Type.Optional(Type.String()),
    params: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    inputs: Type.Optional(Type.Record(Type.String(), Binding)),
    outputs: Type.Optional(Type.Record(Type.String(), PortDecl)),
    outcomes: Type.Optional(Type.Array(Type.String())),
    after: Type.Optional(Type.Array(Type.String())),
    join: Type.Optional(
      Type.Union([
        Type.Literal("any"),
        Type.Literal("all"),
        Type.Object({ n: Type.Integer({ minimum: 1 }) }, { additionalProperties: false }),
      ]),
    ),
    policy: Type.Optional(Policy),
    contract: Type.Optional(Type.Record(Type.String(), Type.String())),
    nodes: Type.Optional(Type.Record(Type.String(), Type.Object({}, { additionalProperties: true }))),
    exits: Type.Optional(Type.Record(Type.String(), Type.Array(Type.String()))),
    ext: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  },
  { additionalProperties: true },
);

/** A workflow's goal: what it's for in words, one metric with a direction and a target, and guardrails with limits.
 *  A metric is the share of runs that end at some of its ends (`ends`), or a measure of every run (`cost`, `minutes`). */
export const Metric = Type.Object(
  {
    name: Type.String(),
    ends: Type.Optional(Type.Array(Type.String())),
    measure: Type.Optional(Type.Union([Type.Literal("cost"), Type.Literal("minutes")])),
    want: Type.Union([Type.Literal("high"), Type.Literal("low")]),
    target: Type.Optional(Type.Number()),
    limit: Type.Optional(Type.Number()),
  },
  { additionalProperties: true },
);
export type Metric = Static<typeof Metric>;

export const Goal = Type.Object(
  { about: Type.String(), metric: Type.Optional(Metric), guardrails: Type.Optional(Type.Array(Metric)) },
  { additionalProperties: true },
);
export type Goal = Static<typeof Goal>;

export const InputDecl = Type.Object(
  {
    type: Type.Optional(Type.String()),
    about: Type.Optional(Type.String()),
    default: Type.Optional(Type.Unknown()),
    sensitive: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: true },
);
export type InputDecl = Static<typeof InputDecl>;

export type Doc = {
  radar: string;
  title: string;
  about?: string;
  goal?: Goal;
  requires?: { plugins?: Record<string, string>; [k: string]: unknown };
  inputs?: Record<string, InputDecl>;
  nodes: Record<string, Node>;
  /** The ways a run finishes, each with the outcome ports that reach it. */
  ends: Record<string, string[]>;
  limits?: {
    /** At most this many node runs in one run, sub-workflows' included. */
    steps?: number;
    /** How long sensitive values are kept: `30d`. */
    retention?: string;
    [k: string]: unknown;
  };
  /** The expression language its `expr` bindings, contracts and conditions use. */
  expr?: string;
  ui?: Record<string, unknown>;
  ext?: Record<string, unknown>;
  [k: string]: unknown;
};

export const DocSchema = Type.Object(
  {
    radar: Type.String(),
    title: Type.String(),
    about: Type.Optional(Type.String()),
    goal: Type.Optional(Goal),
    requires: Type.Optional(
      Type.Object({ plugins: Type.Optional(Type.Record(Type.String(), Type.String())) }, { additionalProperties: true }),
    ),
    inputs: Type.Optional(Type.Record(Type.String(), InputDecl)),
    nodes: Type.Record(Type.String(), NodeSchema),
    ends: Type.Record(Type.String(), Type.Array(Type.String())),
    limits: Type.Optional(
      Type.Object({ steps: Type.Optional(Type.Integer()), retention: Type.Optional(Type.String()) }, { additionalProperties: true }),
    ),
    expr: Type.Optional(Type.String()),
    ui: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    ext: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  },
  { additionalProperties: true },
);

/** A node id, a port's or output's name, an outcome, an end: lowercase letters, digits and dashes. */
export const ID = /^[a-z][a-z0-9-]{0,39}$/;
/** Names a reference starts with that aren't nodes. */
export const RESERVED = ["input", "run", "event", "now", "end", "loop", "item", "all", "any", "self"];

/** One problem with a document or an edit: where (a path such as `nodes.send.inputs.body`), a code, what's wrong, and
 *  how to fix it. Warnings don't stop a save. */
export type Problem = { path: string; code: string; message: string; fix?: string; level: "error" | "warning" };

export class DocError extends Error {
  override name = "DocError";
  readonly problems: Problem[];
  constructor(message: string, problems: Problem[] = []) {
    super(message);
    this.problems = problems;
  }
}

/** Parses a document from JSON text, with its shape checked: what's wrong comes back as problems, never a stack. */
export function parseDoc(text: string): Doc {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (e) {
    throw new DocError(`a workflow is JSON: ${(e as Error).message}`, [
      { path: "", code: "json", message: (e as Error).message, level: "error" },
    ]);
  }
  return shapeOf(v);
}

/** Checks a value has a document's shape and returns it as one. */
export function shapeOf(v: unknown): Doc {
  if (!v || typeof v !== "object" || Array.isArray(v))
    throw new DocError('a workflow is a JSON object: {"radar": "workflow/1", "title": …, "nodes": {…}, "ends": {…}}');
  const d = v as Record<string, unknown>;
  if (d.radar === undefined) d.radar = FORMAT;
  if (d.ends === undefined) d.ends = {};
  const errs = (schema: TSchema, v: unknown, base: string): Problem[] =>
    [...Value.Errors(schema, v)].map((e) => ({
      path: [base, e.instancePath.replace(/^\//, "").replaceAll("/", ".")].filter(Boolean).join("."),
      code: "shape",
      message: e.message,
      level: "error",
    }));
  const problems = errs(DocSchema, d, "");
  const inner = (nodes: unknown, base: string) => {
    if (!nodes || typeof nodes !== "object") return;
    for (const [id, n] of Object.entries(nodes as Record<string, unknown>)) {
      const sub = (n as { nodes?: unknown })?.nodes;
      if (!sub) continue;
      for (const [k, x] of Object.entries(sub as Record<string, unknown>))
        problems.push(...errs(NodeSchema, x, `${base}.${id}.nodes.${k}`));
      inner(sub, `${base}.${id}.nodes`);
    }
  };
  if (!problems.length) inner(d.nodes, "nodes");
  problems.splice(8);
  if (problems.length)
    throw new DocError(`not a workflow: ${problems.map((p) => `${p.path || "(top)"}: ${p.message}`).join("; ")}`, problems);
  return d as Doc;
}

/** A port reference, `<node>.<outcome or output>`, split. */
export function splitPort(ref: string): { node: string; port: string } | null {
  const i = ref.lastIndexOf(".");
  if (i <= 0 || i === ref.length - 1) return null;
  return { node: ref.slice(0, i), port: ref.slice(i + 1) };
}

/** Every node in a document with its path (`nodes.build-loop.nodes.build`) and the graph it's in (its scope's id, or
 *  "" at the top), outermost first. */
export function walk(nodes: Record<string, Node>, scope = "", path = "nodes"): { id: string; node: Node; scope: string; path: string }[] {
  return Object.entries(nodes).flatMap(([id, node]) => [
    { id, node, scope, path: `${path}.${id}` },
    ...(node.nodes ? walk(node.nodes, id, `${path}.${id}.nodes`) : []),
  ]);
}

/** The node with this id anywhere in the document, with the graph it's in. Ids are unique across the whole document. */
export function findNode(d: Doc, id: string): { node: Node; scope: string; path: string; graph: Record<string, Node> } | null {
  const hit = walk(d.nodes).find((x) => x.id === id);
  if (!hit) return null;
  const graph = hit.scope ? (findNode(d, hit.scope)?.node.nodes ?? {}) : d.nodes;
  return { node: hit.node, scope: hit.scope, path: hit.path, graph };
}

/** A copy of a document, deep. */
export const cloneDoc = (d: Doc): Doc => JSON.parse(JSON.stringify(d)) as Doc;

/** A document's JSON in a stable form: keys in the order written, two-space indents. */
export const docText = (d: Doc): string => JSON.stringify(d, null, 2);
