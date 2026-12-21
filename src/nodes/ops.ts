// Editing a workflow by operations (docs/plans/workflow-language.md, "Writing"): small, named changes applied in order
// to a copy of the document, so an agent changes what it means to and nothing else. The result is checked whole before
// anything is saved (check.ts); an operation that can't apply stops the batch, and nothing changes.

import { cloneDoc, type Doc, DocError, findNode, NODE_FIELDS, type Node, splitPort, walk } from "../lib/workflow-doc.ts";
import { nodeType, outcomesOf } from "./types.ts";

export type Op =
  /** A new node, at the top or inside scope `in`. */
  | { op: "add"; id: string; node: Node; in?: string }
  /** Removes a node, and every edge and end that named its outcomes. Inputs that read it are left for the check to
   *  report, so nothing silently loses a value. */
  | { op: "remove"; id: string }
  /** Sets a value by path: `<node>.params.role`, `<node>.policy.timeout`, `title`, `ends.done`, `goal.metric.target`.
   *  `value` null removes it. */
  | { op: "set"; path: string; value: unknown }
  /** `to` starts after `from` (`<node>.<outcome>`). */
  | { op: "connect"; from: string; to: string }
  | { op: "disconnect"; from: string; to: string }
  /** A run, or a scope, ends by `end` when `from` is reached. */
  | { op: "end"; from: string; end: string }
  | { op: "unend"; from: string; end: string }
  /** A new node between an outcome and a node that started after it: `to` starts after the new node's `via` outcome
   *  (default its first). */
  | { op: "insert"; id: string; node: Node; from: string; to: string; via?: string }
  /** A node's type changed, keeping its id, edges and whatever of its params and inputs it's given. */
  | { op: "replace"; id: string; type: string; params?: Record<string, unknown> }
  /** Nodes moved into a new scope node: edges from outside go to the scope, and each outcome that led outside becomes
   *  one of the scope's exits. */
  | { op: "wrap"; id: string; type: string; nodes: string[]; params?: Record<string, unknown> };

export class OpError extends DocError {
  override name = "OpError";
}

const fail = (i: number, o: Op, msg: string): never => {
  throw new OpError(`operation ${i + 1} (${o.op}): ${msg}`, [{ path: `ops.${i}`, code: "op", message: msg, level: "error" }]);
};

/** A value as a change shows it: JSON, cut short, or "unset". */
export const shown = (v: unknown): string => {
  if (v === undefined) return "unset";
  const j = JSON.stringify(v);
  return j.length > 120 ? `${j.slice(0, 117)}…` : j;
};

const graphOf = (d: Doc, scope: string | undefined): Record<string, Node> | null => {
  if (!scope) return d.nodes;
  const s = findNode(d, scope);
  if (!s) return null;
  s.node.nodes ??= {};
  return s.node.nodes;
};

/** The ends map of the graph a node is in: the run's `ends`, or its scope's `exits`. */
const exitsFor = (d: Doc, nodeId: string): Record<string, string[]> | null => {
  const f = findNode(d, nodeId);
  if (!f) return null;
  if (!f.scope) return d.ends;
  const s = findNode(d, f.scope);
  if (!s) return null;
  s.node.exits ??= {};
  return s.node.exits;
};

/** Applies operations to a copy of `doc`, in order; returns the new document and what each did, in words. */
export function applyOps(doc: Doc, ops: Op[]): { doc: Doc; did: string[] } {
  const d = cloneDoc(doc);
  const did: string[] = [];
  for (const [i, o] of ops.entries()) {
    switch (o.op) {
      case "add": {
        if (findNode(d, o.id)) fail(i, o, `there's a node ${o.id} already`);
        const g = graphOf(d, o.in);
        if (!g) fail(i, o, `no scope ${o.in}`);
        (g as Record<string, Node>)[o.id] = o.node;
        did.push(`added ${o.id} (${o.node.type})${o.in ? ` in ${o.in}` : ""}`);
        continue;
      }
      case "remove": {
        const f = findNode(d, o.id);
        if (!f) return fail(i, o, `no node ${o.id}`);
        delete f.graph[o.id];
        const gone = new Set([o.id, ...walk(f.node.nodes ?? {}).map((x) => x.id)]);
        const named = (p: string) => gone.has(splitPort(p)?.node ?? "");
        let edges = 0;
        for (const x of walk(d.nodes))
          if (x.node.after?.some(named)) {
            edges += x.node.after.filter(named).length;
            x.node.after = x.node.after.filter((p) => !named(p));
            if (!x.node.after.length) delete x.node.after;
          }
        for (const map of [d.ends, ...walk(d.nodes).flatMap((x) => (x.node.exits ? [x.node.exits] : []))])
          for (const [k, ports] of Object.entries(map)) {
            const kept = ports.filter((p) => !named(p));
            if (kept.length !== ports.length) edges += ports.length - kept.length;
            if (kept.length) map[k] = kept;
            else delete map[k];
          }
        did.push(`removed ${o.id}${edges ? ` and ${edges} edge${edges === 1 ? "" : "s"} to it` : ""}`);
        continue;
      }
      case "set": {
        const parts = o.path.split(".");
        const head = parts[0] as string;
        let target: Record<string, unknown>;
        let rest: string[];
        let where = "";
        const f = findNode(d, head);
        if (f && parts.length > 1) {
          // A path may go through the scopes a node is in: build.review.params and build.nodes.review.params are
          // review's params, as review.params is.
          let node = f.node;
          where = head;
          rest = parts.slice(1);
          for (;;) {
            const via = rest[0] === "nodes" && rest.length > 2 ? 1 : 0;
            const inner = node.nodes?.[rest[via] as string];
            if (!inner || rest.length < via + 2) break;
            where = rest[via] as string;
            node = inner;
            rest = rest.slice(via + 1);
          }
          const field = rest[0] as string;
          if (!(NODE_FIELDS as readonly string[]).includes(field))
            fail(
              i,
              o,
              findNode(d, field)
                ? `${o.path}: ${field} isn't in ${where}: it's a node elsewhere, named by its id alone (${rest.join(".")})`
                : `${o.path}: ${field} isn't a field of a node (a node has ${NODE_FIELDS.join(", ")})${
                    (nodeType(node.type)?.params as { properties?: Record<string, unknown> } | undefined)?.properties?.[field] !== undefined
                      ? `; ${field} is one of ${where}'s params: ${where}.params.${rest.join(".")}`
                      : ""
                  }`,
            );
          target = node as Record<string, unknown>;
        } else if (["title", "about", "goal", "inputs", "ends", "limits", "requires", "ui", "ext"].includes(head)) {
          target = d as Record<string, unknown>;
          rest = parts;
        } else return fail(i, o, `${o.path}: no node ${head} (or name a field of the workflow: title, about, goal, inputs, ends, limits)`);
        if (rest[0] === "type" || rest[0] === "nodes")
          fail(i, o, `change a node's ${rest[0]} with ${rest[0] === "type" ? "replace" : "add, remove or wrap"}`);
        let cur = target;
        for (const k of rest.slice(0, -1)) {
          if (cur[k] === undefined || cur[k] === null) cur[k] = {};
          if (typeof cur[k] !== "object") fail(i, o, `${o.path}: ${k} isn't an object`);
          cur = cur[k] as Record<string, unknown>;
        }
        const last = rest.at(-1) as string;
        const path = [where, ...rest].filter(Boolean).join(".");
        const was = cur[last];
        const removing = o.value === null || o.value === undefined;
        if (removing) delete cur[last];
        else cur[last] = o.value;
        if (JSON.stringify(was) === JSON.stringify(removing ? undefined : o.value))
          did.push(`${path} is ${shown(was)} already: nothing changed`);
        else did.push(`${path}: ${shown(was)} → ${shown(removing ? undefined : o.value)}`);
        continue;
      }
      case "connect":
      case "disconnect": {
        const sp = splitPort(o.from);
        if (!sp || !findNode(d, sp.node)) fail(i, o, `${o.from}: name <node>.<outcome> of a node there is`);
        const t = findNode(d, o.to);
        if (!t) return fail(i, o, `no node ${o.to}`);
        const after = t.node.after ?? [];
        if (o.op === "connect") {
          if (after.includes(o.from)) fail(i, o, `${o.to} already starts after ${o.from}`);
          t.node.after = [...after, o.from];
          did.push(`${o.to} now starts after ${o.from}`);
        } else {
          if (!after.includes(o.from)) fail(i, o, `${o.to} doesn't start after ${o.from}`);
          t.node.after = after.filter((p) => p !== o.from);
          if (!t.node.after.length) delete t.node.after;
          did.push(`${o.to} no longer starts after ${o.from}`);
        }
        continue;
      }
      case "end":
      case "unend": {
        const sp = splitPort(o.from);
        if (!sp) return fail(i, o, `${o.from}: name <node>.<outcome>`);
        const map = exitsFor(d, sp.node);
        if (!map) return fail(i, o, `no node ${sp.node}`);
        const ports = map[o.end] ?? [];
        if (o.op === "end") {
          if (ports.includes(o.from)) fail(i, o, `${o.from} already ends it by ${o.end}`);
          map[o.end] = [...ports, o.from];
          did.push(`${o.from} now ends ${findNode(d, sp.node)?.scope || "the run"} by ${o.end}`);
        } else {
          if (!ports.includes(o.from)) fail(i, o, `${o.from} doesn't end it by ${o.end}`);
          const kept = ports.filter((p) => p !== o.from);
          if (kept.length) map[o.end] = kept;
          else delete map[o.end];
          did.push(`${o.from} no longer ends it by ${o.end}`);
        }
        continue;
      }
      case "insert": {
        if (findNode(d, o.id)) fail(i, o, `there's a node ${o.id} already`);
        const sp = splitPort(o.from);
        const src = sp ? findNode(d, sp.node) : null;
        const to = findNode(d, o.to);
        if (!src || !to) return fail(i, o, `${!src ? o.from : o.to} isn't there`);
        if (!(to.node.after ?? []).includes(o.from)) fail(i, o, `${o.to} doesn't start after ${o.from}: connect them, or insert elsewhere`);
        const t = nodeType(o.node.type);
        const via = o.via ?? (t ? outcomesOf(t, o.node, { doc: d })[0]?.name : undefined);
        if (!via) return fail(i, o, `say which of ${o.id}'s outcomes leads on to ${o.to} (via)`);
        src.graph[o.id] = { ...o.node, after: [o.from] };
        to.node.after = (to.node.after ?? []).map((p) => (p === o.from ? `${o.id}.${via}` : p));
        did.push(`inserted ${o.id} between ${o.from} and ${o.to} (by ${via})`);
        continue;
      }
      case "replace": {
        const f = findNode(d, o.id);
        if (!f) return fail(i, o, `no node ${o.id}`);
        const was = f.node.type;
        f.node.type = o.type;
        if (o.params) f.node.params = o.params;
        did.push(`${o.id} is now ${o.type} (was ${was})`);
        continue;
      }
      case "wrap": {
        if (findNode(d, o.id)) fail(i, o, `there's a node ${o.id} already`);
        if (!o.nodes.length) fail(i, o, "name the nodes to wrap");
        const found = o.nodes.map((id) => findNode(d, id));
        if (found.some((f) => !f)) fail(i, o, `no node ${o.nodes[found.findIndex((f) => !f)]}`);
        const scope = (found[0] as NonNullable<(typeof found)[0]>).scope;
        if (found.some((f) => f?.scope !== scope)) fail(i, o, "the nodes to wrap are in one graph");
        const graph = (found[0] as NonNullable<(typeof found)[0]>).graph;
        const inside = new Set(o.nodes);
        const isIn = (p: string) => inside.has(splitPort(p)?.node ?? "");
        const wrapped: Record<string, Node> = {};
        const outerAfter = new Set<string>();
        for (const id of o.nodes) {
          const n = graph[id] as Node;
          const own = (n.after ?? []).filter(isIn);
          for (const p of (n.after ?? []).filter((x) => !isIn(x))) outerAfter.add(p);
          wrapped[id] = { ...n, ...(own.length ? { after: own } : {}) };
          if (!own.length) delete wrapped[id].after;
          delete graph[id];
        }
        // Each inner outcome something outside reads becomes an exit of the scope, named for it.
        const exits: Record<string, string[]> = {};
        const exitFor = (p: string): string => {
          const sp = splitPort(p) as { node: string; port: string };
          const name = Object.entries(exits).find(([, ps]) => ps.includes(p))?.[0] ?? (exits[sp.port] ? `${sp.node}-${sp.port}` : sp.port);
          exits[name] = [...new Set([...(exits[name] ?? []), p])];
          return `${o.id}.${name}`;
        };
        for (const n of Object.values(graph)) if (n.after?.some(isIn)) n.after = n.after.map((p) => (isIn(p) ? exitFor(p) : p));
        const outerEnds = scope ? (findNode(d, scope)?.node.exits ?? {}) : d.ends;
        for (const [k, ports] of Object.entries(outerEnds)) outerEnds[k] = ports.map((p) => (isIn(p) ? exitFor(p) : p));
        graph[o.id] = {
          type: o.type,
          ...(o.params ? { params: o.params } : {}),
          ...(outerAfter.size ? { after: [...outerAfter] } : {}),
          nodes: wrapped,
          exits,
        };
        did.push(`wrapped ${o.nodes.join(", ")} in ${o.id} (${o.type}), with exits ${Object.keys(exits).join(", ") || "none yet"}`);
        continue;
      }
      default:
        fail(i, o, `no operation ${(o as { op: string }).op}: add, remove, set, connect, disconnect, end, unend, insert, replace, wrap`);
    }
  }
  return { doc: d, did };
}

/** Parses operations from JSON: a list, or one. */
export function parseOps(text: string): Op[] {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (e) {
    throw new OpError(`operations are JSON: ${(e as Error).message}`);
  }
  const list = Array.isArray(v) ? v : [v];
  list.forEach((o, i) => {
    if (!o || typeof o !== "object" || typeof (o as { op?: unknown }).op !== "string")
      throw new OpError(
        `operation ${i + 1}: each is an object with "op": add, remove, set, connect, disconnect, end, unend, insert, replace, wrap`,
      );
  });
  return list as Op[];
}

/** What changed between two documents, a line each: a node added (+) or removed (-), or a value changed (~), with what it was and is. */
export function diffDocs(a: Doc | null, b: Doc): string[] {
  const before = new Map(walk(a?.nodes ?? {}).map((x) => [x.id, x.node]));
  const after = new Map(walk(b.nodes).map((x) => [x.id, x.node]));
  const out: string[] = [];
  for (const [id, n] of after) if (!before.has(id)) out.push(`+ ${id} (${n.type})`);
  for (const [id, n] of before) if (!after.has(id)) out.push(`- ${id} (${n.type})`);
  for (const [id, n] of after) {
    const was = before.get(id);
    if (was) out.push(...settingChanges({ ...was, nodes: undefined }, { ...n, nodes: undefined }, id));
  }
  if (a) for (const k of ["title", "about", "goal", "inputs", "limits", "ends"] as const) out.push(...settingChanges(a[k], b[k], k));
  return out;
}

/** Each value that differs between `a` and `b`, by its path under `base`: `~ review.params.scope: unset → "since-last-pass"`.
 *  Lists and values that aren't objects are compared whole. */
function settingChanges(a: unknown, b: unknown, base: string): string[] {
  const leaves = (v: unknown, path: string, into: Map<string, unknown>): Map<string, unknown> => {
    if (v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length)
      for (const [k, x] of Object.entries(v)) leaves(x, `${path}.${k}`, into);
    else if (v !== undefined) into.set(path, v);
    return into;
  };
  const was = leaves(a, base, new Map());
  const now = leaves(b, base, new Map());
  const out: string[] = [];
  for (const path of new Set([...was.keys(), ...now.keys()]))
    if (JSON.stringify(was.get(path)) !== JSON.stringify(now.get(path)))
      out.push(`~ ${path}: ${shown(was.get(path))} → ${shown(now.get(path))}`);
  return out;
}

/** The nodes a change removes (with everything inside them). */
export const removedBy = (a: Doc | null, b: Doc): string[] => {
  const kept = new Set(walk(b.nodes).map((x) => x.id));
  return walk(a?.nodes ?? {})
    .map((x) => x.id)
    .filter((id) => !kept.has(id));
};
