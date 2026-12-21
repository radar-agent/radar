// The checker (docs/plans/workflow-language.md, "Writing"): everything wrong with a workflow document, each problem
// with where it is, a code, what's wrong and how to fix it. Every save goes through it whole, whatever wrote the
// document; errors stop a save, warnings (an outcome nothing handles, a value that may be missing) don't.

import { Value } from "typebox/value";
import { type Expr, type ExprError, parseExpr, pathsOf, templatePaths, unguardedPaths } from "../lib/expr.ts";
import { type Doc, FORMAT, ID, type Metric, NODE_FIELDS, type Node, type Problem, RESERVED, splitPort, walk } from "../lib/workflow-doc.ts";
import {
  assignable,
  type CheckCtx,
  itemType,
  type NodeType,
  newestType,
  nodeType,
  outcomesOf,
  outputsOf,
  parseTypeRef,
  portsOf,
  readNodeSources,
  TIMED_OUT,
  valueType,
} from "./types.ts";

const DURATION = /^(\d+)(m|h|d|w)$/;
/** A duration (`30m`, `6h`, `2d`, `1w`) in ms, or null. */
export function durationMs(d: string): number | null {
  const m = DURATION.exec(d.trim());
  return m ? Number(m[1]) * ({ m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 } as const)[m[2] as "m"] : null;
}

/** How deep scopes nest. */
export const MAX_SCOPE_DEPTH = 5;
/** The most node runs in one run, when the workflow doesn't say. */
export const MAX_STEPS = 50;
const INPUT_NAME = /^[a-z][a-z0-9_-]{0,39}$/;

/** What every node offers beside its outputs: the outcome it ended by. */
export const OUTCOME = "outcome";

/** The roots of a reference: what a `from`, an expression or a template may start with besides a node. */
const ROOTS = ["input", "run", "now", "event", "loop", "item", "map"];

type Info = { id: string; node: Node; scope: string; path: string; type: NodeType | null };

/** Everything wrong with a document, errors first. */
export function check(doc: Doc, ctx: Omit<CheckCtx, "doc"> = {}): Problem[] {
  const c: CheckCtx = { ...ctx, doc };
  if (c.home) readNodeSources(c.home);
  const out: Problem[] = [];
  const err = (path: string, code: string, message: string, fix?: string) =>
    out.push({ path, code, message, level: "error", ...(fix ? { fix } : {}) });
  const warn = (path: string, code: string, message: string, fix?: string) =>
    out.push({ path, code, message, level: "warning", ...(fix ? { fix } : {}) });

  if (doc.radar !== FORMAT) err("radar", "format", `this Radar reads ${FORMAT}, not ${String(doc.radar)}`, `set "radar": "${FORMAT}"`);
  if (doc.expr !== undefined && doc.expr !== "radar/1")
    err("expr", "expr-language", `this Radar's expressions are radar/1, not ${doc.expr}`, 'leave "expr" out, or set it to "radar/1"');
  if (!doc.title?.trim()) err("title", "title", "a workflow needs a title: what it does, in a line", 'add "title": "…"');
  for (const [k, v] of Object.entries(doc.inputs ?? {})) {
    if (!INPUT_NAME.test(k)) err(`inputs.${k}`, "name", "an input's name is lowercase letters, digits, dashes and underscores");
    if (v.type && !valueType(v.type))
      err(`inputs.${k}.type`, "value-type", `no value type ${v.type}`, "radar flow types --values lists them");
  }
  if (doc.limits?.steps !== undefined && !(Number.isInteger(doc.limits.steps) && doc.limits.steps >= 1 && doc.limits.steps <= 500))
    err("limits.steps", "limit", "limits.steps is a whole number from 1 to 500");
  if (doc.limits?.retention !== undefined && durationMs(doc.limits.retention) === null)
    err("limits.retention", "duration", "a retention is a duration: 7d, 30d, 12w");

  const all = walk(doc.nodes);
  const info = new Map<string, Info>();
  for (const x of all) {
    if (info.has(x.id))
      err(x.path, "duplicate-id", `${x.id} is already a node (at ${info.get(x.id)?.path}): ids are unique in the whole workflow`);
    info.set(x.id, { ...x, type: nodeType(x.node.type) });
  }
  if (!all.length) err("nodes", "empty", "a workflow needs at least one node", "radar flow types lists what you can use");

  // Each graph: the top's and each scope's.
  const graphs = new Map<string, Info[]>();
  for (const i of info.values()) graphs.set(i.scope, [...(graphs.get(i.scope) ?? []), i]);

  for (const i of info.values()) {
    const { id, node: n, path } = i;
    if (!ID.test(id) || RESERVED.includes(id))
      err(
        path,
        "id",
        `"${id}" can't be a node's id: lowercase letters, digits and dashes, starting with a letter${RESERVED.includes(id) ? `, and not ${RESERVED.join(", ")}` : ""}`,
      );
    for (const k of Object.keys(n))
      if (!(NODE_FIELDS as readonly string[]).includes(k))
        err(
          `${path}.${k}`,
          "unknown-field",
          info.has(k)
            ? `${k} isn't a field of a node: it's a node of its own, named by its id alone (${k}.params…), wherever it is`
            : `${k} isn't a field of a node (a node has ${NODE_FIELDS.join(", ")})`,
          info.has(k) ? `remove ${id}.${k}, and set what you meant on ${k} itself` : "put your own data in ext",
        );
    const ref = parseTypeRef(n.type);
    if (!ref) {
      err(`${path}.type`, "type-ref", `"${n.type}" isn't a type: write <namespace>/<name>@<major>, such as core/agent@1`);
      continue;
    }
    const t = i.type;
    if (!t) {
      const newest = newestType(ref.id);
      const plugin = ref.id.split("/")[0] as string;
      err(
        `${path}.type`,
        "not-installed",
        newest ? `${ref.id} is installed at @${newest.version}, not @${ref.version}` : `no node type ${ref.id} is installed`,
        newest
          ? `use ${ref.id}@${newest.version} (radar flow type ${ref.id})`
          : plugin === "core"
            ? "radar flow types lists the types there are"
            : `install the plugin that adds it${doc.requires?.plugins?.[plugin] ? ` (${plugin} ${doc.requires.plugins[plugin]})` : ""}`,
      );
      continue;
    }
    if (t.deprecated)
      warn(`${path}.type`, "deprecated", `${n.type} is deprecated: ${t.deprecated}`, t.replacedBy ? `use ${t.replacedBy}` : undefined);
    if (t.trigger && i.scope)
      err(path, "trigger-in-scope", "a trigger starts a run: it belongs at the top of the workflow, not in a scope");
    if (t.trigger && n.after?.length) err(`${path}.after`, "trigger-after", "a trigger starts the run, so nothing comes before it");
    if (Boolean(t.scope) !== Boolean(n.nodes))
      err(path, "scope", t.scope ? `${n.type} holds a graph of its own: give it "nodes" and "exits"` : `${n.type} doesn't hold nodes`);
    if (n.exits && !t.scope) err(`${path}.exits`, "scope", `only a scope has exits; ${n.type} isn't one`);
    if (t.scope) {
      const depth = i.path.split(".nodes.").length;
      if (depth > MAX_SCOPE_DEPTH) err(path, "depth", `scopes nest at most ${MAX_SCOPE_DEPTH} deep`);
    }

    // Params, against the type's schema.
    for (const e of [...Value.Errors(t.params, n.params ?? {})].slice(0, 5))
      err(`${path}.params${e.instancePath.replaceAll("/", ".")}`, "param", e.message, `radar flow type ${t.id} shows its params`);

    // Inputs.
    const ports = portsOf(t, "inputs", n);
    for (const [name, b] of Object.entries(n.inputs ?? {})) {
      const p = ports.find((x) => x.name === name);
      const where = `${path}.inputs.${name}`;
      if (!p) {
        err(
          where,
          "no-input",
          `${n.type} has no input ${name}`,
          ports.length ? `its inputs: ${ports.map((x) => x.name).join(", ")}` : "it takes none",
        );
        continue;
      }
      if ("from" in b) {
        const src = fromProblem(b.from, i, info, doc);
        if (src.error) err(where, src.code, src.error, src.fix);
        else if (src.type && !assignable(src.type, p.type))
          err(
            where,
            "type",
            `${name} takes ${p.type}, and ${b.from} is ${src.type}`,
            `bind ${name} to a ${p.type}, or change what it reads`,
          );
        else if (src.maybe)
          warn(
            where,
            "maybe-missing",
            `${b.from} may not have run on every path to ${id}: when it hasn't, ${id} stops the run as stuck`,
            "read it where it's certain, or use an expression with coalesce(…)",
          );
      } else if ("expr" in b) out.push(...exprProblems(where, b.expr, i, info, doc));
      else if ("template" in b) out.push(...templateProblems(where, b.template, i, info, doc));
    }
    for (const p of ports)
      if (p.required && !n.inputs?.[p.name])
        err(
          `${path}.inputs`,
          "input-needed",
          `${id} needs input ${p.name} (${p.about})`,
          `"inputs": {"${p.name}": {"from": "<node>.<output>"}}`,
        );

    // Templates in params that take them.
    for (const k of t.templates ?? []) {
      const v = n.params?.[k];
      if (typeof v === "string") out.push(...templateProblems(`${path}.params.${k}`, v, i, info, doc));
    }

    // Declared outputs and outcomes.
    if (n.outputs && !t.declares?.outputs)
      err(`${path}.outputs`, "declares", `${n.type} has its own outputs; a node of it doesn't declare them`);
    for (const [k, d] of Object.entries(n.outputs ?? {})) {
      if (!INPUT_NAME.test(k)) err(`${path}.outputs.${k}`, "name", "an output's name is lowercase letters, digits, dashes and underscores");
      if (!valueType(d.type))
        err(`${path}.outputs.${k}.type`, "value-type", `no value type ${d.type}`, "radar flow types --values lists them");
    }
    if (n.outcomes && !t.declares?.outcomes)
      err(`${path}.outcomes`, "declares", `${n.type}'s outcomes are its own; a node of it doesn't declare them`);
    const outcomes = outcomesOf(t, n, c);
    for (const o of n.outcomes ?? [])
      if (!ID.test(o)) err(`${path}.outcomes`, "name", `an outcome is lowercase letters, digits and dashes, not "${o}"`);

    // Edges in.
    for (const [k, port] of (n.after ?? []).entries()) {
      const where = `${path}.after.${k}`;
      const sp = splitPort(port);
      const src = sp ? info.get(sp.node) : undefined;
      if (!sp || !src) {
        err(where, "no-node", `${port}: no node ${sp?.node ?? port}`, "after names <node>.<outcome>");
        continue;
      }
      if (src.scope !== i.scope)
        err(
          where,
          "cross-scope",
          `${port}: ${sp.node} is in another graph${src.scope ? ` (${src.scope}'s)` : " (the top)"}; edges stay in one graph`,
          i.scope ? `a node in ${i.scope} with no after starts when its scope does` : undefined,
        );
      else if (sp.node === id) err(where, "self", `${id} can't start after itself: repeat work with a core/loop`);
      else if (src.type && !outcomesOf(src.type, src.node, c).some((o) => o.name === sp.port))
        err(
          where,
          "no-outcome",
          `${sp.node} never ends by ${sp.port}`,
          `its outcomes: ${outcomesOf(src.type, src.node, c)
            .map((o) => o.name)
            .join(", ")}`,
        );
    }
    if (n.join && (n.after?.length ?? 0) < 2) warn(`${path}.join`, "join", "join only matters with two or more ports in after");
    if (typeof n.join === "object" && n.join.n > (n.after?.length ?? 0))
      err(
        `${path}.join.n`,
        "join",
        `${id} would wait for ${n.join.n} tokens and has ${n.after?.length ?? 0} ports in after`,
        "n is at most the ports in after",
      );

    // Policy and contract.
    if (n.policy?.timeout !== undefined && durationMs(n.policy.timeout) === null)
      err(`${path}.policy.timeout`, "duration", "a timeout is a duration: 30m, 6h, 2d or 1w");
    if (n.policy?.retry) {
      const r = n.policy.retry;
      if (!(Number.isInteger(r.max) && r.max >= 1 && r.max <= 5)) err(`${path}.policy.retry.max`, "retry", "retry's max is 1 to 5");
      for (const o of r.on ?? [])
        if (!outcomes.some((x) => x.name === o)) err(`${path}.policy.retry.on`, "no-outcome", `${id} never ends by ${o}`);
    }
    const outs = outputsOf(t, n);
    for (const [k, e] of Object.entries(n.contract ?? {})) {
      if (!outs.some((o) => o.name === k))
        err(
          `${path}.contract.${k}`,
          "no-output",
          `${id} has no output ${k}`,
          `its outputs: ${outs.map((o) => o.name).join(", ") || "none"}`,
        );
      try {
        parseExpr(e);
      } catch (x) {
        err(`${path}.contract.${k}`, "expr", (x as ExprError).message);
      }
    }

    for (const e of t.exprs?.(n) ?? []) out.push(...exprProblems(`${path}.params.${e.path}`, e.expr, i, info, doc));

    if (t.validate)
      for (const p of t.validate(n, c)) out.push({ ...p, path: "path" in p && p.path ? `${path}.${p.path}` : path } as Problem);
  }

  // Each graph: no cycles, its ends or exits name real ports, and what nothing handles.
  for (const [scope, nodes] of graphs) {
    const owner = scope ? info.get(scope) : undefined;
    const exits = scope ? (owner?.node.exits ?? {}) : doc.ends;
    const where = scope ? `${owner?.path}.exits` : "ends";
    const loop = owner?.type?.scope === "loop";
    if (!Object.keys(exits).filter((k) => k !== "again").length)
      err(
        where,
        "no-end",
        scope ? `${scope} never ends: give it exits` : "no ends: a run could never finish",
        scope ? `"exits": {"done": ["<node>.<outcome>"]}` : `"ends": {"done": ["<node>.<outcome>"]}`,
      );
    for (const [name, ports] of Object.entries(exits)) {
      if (!ID.test(name)) err(`${where}.${name}`, "name", `an end's name is lowercase letters, digits and dashes, not "${name}"`);
      if (name === "again" && !loop) err(`${where}.again`, "again", "only a loop starts again");
      for (const port of ports) {
        const sp = splitPort(port);
        const src = sp ? info.get(sp.node) : undefined;
        if (!sp || !src || src.scope !== scope) err(`${where}.${name}`, "no-node", `${port}: no node ${sp?.node ?? port} in this graph`);
        else if (src.type && !outcomesOf(src.type, src.node, c).some((o) => o.name === sp.port))
          err(`${where}.${name}`, "no-outcome", `${sp.node} never ends by ${sp.port}`);
      }
    }
    const cycle = findCycle(nodes);
    if (cycle) err(cycle.path, "cycle", `${cycle.ids.join(" → ")} runs in a circle: repeat work inside a core/loop instead`);
    const handled = new Set([...nodes.flatMap((x) => x.node.after ?? []), ...Object.values(exits).flat()]);
    for (const x of nodes) {
      if (!x.type) continue;
      const loose = outcomesOf(x.type, x.node, c).filter(
        // A type's own default timeout is a backstop: its timed-out goes unwarned unless the node sets the timeout.
        (o) =>
          !handled.has(`${x.id}.${o.name}`) &&
          !(x.node.policy?.retry?.on ?? []).includes(o.name) &&
          !(o.name === TIMED_OUT && !x.node.policy?.timeout),
      );
      if (!loose.length) continue;
      const names = loose.map((o) => o.name);
      const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}` : names[0];
      warn(
        x.path,
        "unhandled",
        `when ${x.id} ends by ${list}, nothing follows: the run stops as stuck`,
        `follow ${names.length > 1 ? "them" : "it"} (${names.map((o) => `${x.id}.${o}`).join(", ")}) in a node's after, or list ${names.length > 1 ? "them" : "it"} in ${scope ? `${scope}'s exits` : "ends"}`,
      );
    }
  }

  // The goal names ends there are.
  const ends = Object.keys(doc.ends);
  const metrics: [string, Metric | undefined][] = [
    ["goal.metric", doc.goal?.metric],
    ...(doc.goal?.guardrails ?? []).map((g, j): [string, Metric] => [`goal.guardrails.${j}`, g]),
  ];
  for (const [k, m] of metrics)
    for (const e of m?.ends ?? [])
      if (!ends.includes(e)) err(`${k}.ends`, "no-end", `the workflow has no end ${e}`, `its ends: ${ends.join(", ")}`);

  return [...out.filter((p) => p.level === "error"), ...out.filter((p) => p.level === "warning")];
}

export const errorsOf = (ps: Problem[]) => ps.filter((p) => p.level === "error");

/** One problem per line: `nodes.send.inputs.body: … (fix: …)`. */
export const problemText = (ps: Problem[]): string =>
  ps
    .map((p) => `${p.level === "warning" ? "warning: " : ""}${p.path || "(top)"}: ${p.message}${p.fix ? ` (fix: ${p.fix})` : ""}`)
    .join("\n");

/** The nodes a node is certain to come after: on every path to it. A node with no after in a scope comes after the
 *  scope's own. */
function dominators(id: string, info: Map<string, Info>, seen = new Set<string>()): Set<string> {
  const i = info.get(id);
  if (!i || seen.has(id)) return new Set();
  seen.add(id);
  const srcs = (i.node.after ?? []).map((p) => splitPort(p)?.node).filter((x): x is string => Boolean(x && info.has(x)));
  if (!srcs.length) return i.scope ? new Set([i.scope, ...dominators(i.scope, info, seen)]) : new Set();
  const each = srcs.map((s) => new Set([s, ...dominators(s, info, new Set(seen))]));
  const [head, ...rest] = each as [Set<string>, ...Set<string>[]];
  for (const x of head) if (rest.some((s) => !s.has(x))) head.delete(x);
  // `join: all` waits for every port, so a source that always runs (nothing before it) has run by then.
  if (i.node.join === "all")
    for (const s of srcs) if (!info.get(s)?.node.after?.length) for (const x of [s, ...dominators(s, info, new Set(seen))]) head.add(x);
  return head;
}

/** The nodes a node may come after: on some path to it. */
function ancestors(id: string, info: Map<string, Info>, seen = new Set<string>()): Set<string> {
  const i = info.get(id);
  if (!i || seen.has(id)) return seen;
  seen.add(id);
  for (const p of i.node.after ?? []) {
    const s = splitPort(p)?.node;
    if (s) ancestors(s, info, seen);
  }
  if (i.scope) ancestors(i.scope, info, seen);
  return seen;
}

/** Whether a `from` reads something there is: a root (input, run, …), or an output of a node that comes before. */
function fromProblem(
  from: string,
  i: Info,
  info: Map<string, Info>,
  doc: Doc,
): { error?: string; code: string; fix?: string; type?: string; maybe?: boolean } {
  const parts = from.split(".");
  const [head, second] = parts as [string, string | undefined];
  if (ROOTS.includes(head)) return rootProblem(parts, i, info, doc);
  const src = info.get(head);
  if (!src) return { error: `${from}: no node ${head}`, code: "no-node", fix: "a from reads <node>.<output>, input.<name> or run.title" };
  if (!second) return { error: `${from}: name one of ${head}'s outputs`, code: "no-output" };
  const outs = src.type ? outputsOf(src.type, src.node) : [];
  // Every node has its outcome to read, beside its outputs: `docs.outcome == 'done'`.
  const out = outs.find((o) => o.name === second) ?? (second === OUTCOME ? { name: OUTCOME, type: "text" } : undefined);
  if (src.type && !out)
    return {
      error: `${head} has no output ${second}`,
      code: "no-output",
      fix: outs.length
        ? `its outputs: ${outs.map((o) => o.name).join(", ")}`
        : src.type.declares?.outputs
          ? `declare it: "outputs": {"${second}": {"type": "text"}} on ${head}`
          : `${head} has no outputs`,
    };
  if (head === i.id) return { error: `${i.id} can't read its own output`, code: "self" };
  if (!ancestors(i.id, info).has(head))
    return {
      error: `${head} doesn't come before ${i.id}, so its output isn't there to read`,
      code: "not-before",
      fix: `start ${i.id} after ${head}, or read something that comes before`,
    };
  const maybe = !dominators(i.id, info).has(head);
  return { code: "", ...(out && parts.length === 2 ? { type: out.type } : {}), maybe };
}

function rootProblem(
  parts: string[],
  i: Info,
  info: Map<string, Info>,
  doc: Doc,
): { error?: string; code: string; fix?: string; type?: string } {
  const [head, second] = parts as [string, string | undefined];
  if (head === "input") {
    if (!second || !doc.inputs?.[second])
      return {
        error: `the workflow has no input ${second ?? ""}`,
        code: "no-input",
        fix: `its inputs: ${Object.keys(doc.inputs ?? {}).join(", ") || "none"} (add one under "inputs")`,
      };
    return { code: "", type: doc.inputs[second]?.type ?? "text" };
  }
  if (head === "run") {
    if (!second || !["title", "brief", "id", "repo", "stream", "workflow", "version"].includes(second))
      return { error: `run has title, brief, id, repo, stream, workflow and version`, code: "no-field" };
    return { code: "", type: second === "version" ? "number" : "text" };
  }
  if (head === "now") return { code: "", type: "number" };
  if (i.type?.roots?.includes(head)) return { code: "", type: "json" };
  if (head === "loop") {
    const inLoop = [...ancestors(i.id, info)].some((a) => info.get(a)?.type?.scope === "loop" && isInside(i.id, a, info));
    if (!inLoop) return { error: "loop is only inside a core/loop", code: "no-loop" };
    if (second !== "iteration") return { error: "loop has iteration, the round from 1", code: "no-field" };
    return { code: "", type: "number" };
  }
  if (head === "item" || head === "map") {
    // The innermost map around it.
    let m: Info | undefined;
    for (let s: string | undefined = i.scope; s && !m; s = info.get(s)?.scope) if (info.get(s)?.type?.scope === "map") m = info.get(s);
    if (!m) return { error: `${head} is only inside a core/map`, code: "no-map" };
    if (head === "map") {
      if (second !== "index") return { error: "map has index, the item's place from 1", code: "no-field" };
      return { code: "", type: "number" };
    }
    const b = m.node.inputs?.items;
    const of = b && "from" in b ? fromProblem(b.from, m, info, doc).type : undefined;
    const item = of ? (itemType(of) ?? "json") : "json";
    return { code: "", type: parts.length === 1 ? item : "json" };
  }
  return { error: `${head} is a trigger's: read the trigger node's outputs instead (<trigger>.<output>)`, code: "no-root" };
}

const isInside = (id: string, scope: string, info: Map<string, Info>): boolean => {
  for (let s = info.get(id)?.scope; s; s = info.get(s)?.scope) if (s === scope) return true;
  return false;
};

/** `bare`: the paths that may not be missing (those read outside a coalesce(…)); all of them unless given. */
function refProblems(where: string, paths: string[][], i: Info, info: Map<string, Info>, doc: Doc, bare = paths): Problem[] {
  const out: Problem[] = [];
  const warned = new Set(bare.map((p) => p.join(".")));
  const seen = new Set<string>();
  for (const p of paths) {
    if (seen.has(p.join("."))) continue;
    seen.add(p.join("."));
    const r = fromProblem(p.join("."), i, info, doc);
    if (r.error) out.push({ path: where, code: r.code, message: r.error, level: "error", ...(r.fix ? { fix: r.fix } : {}) });
    else if (r.maybe && warned.has(p.join(".")))
      out.push({
        path: where,
        code: "maybe-missing",
        message: `${p.join(".")} may not have run on every path to ${i.id}`,
        level: "warning",
        fix: "read it where it's certain, or use coalesce(…)",
      });
  }
  return out;
}

function exprProblems(where: string, src: string, i: Info, info: Map<string, Info>, doc: Doc): Problem[] {
  try {
    const e = parseExpr(src);
    return [...refProblems(where, pathsOf(e), i, info, doc, unguardedPaths(e)), ...comparisonProblems(where, e, doc)];
  } catch (e) {
    return [{ path: where, code: "expr", message: (e as ExprError).message, level: "error" }];
  }
}

const litType = (v: unknown): string | null =>
  typeof v === "boolean" ? "bool" : typeof v === "number" ? "number" : typeof v === "string" ? "text" : null;

/** A workflow input compared with a literal of another type (`input.urgent == 'true'` for a bool): never equal. */
function comparisonProblems(where: string, e: Expr, doc: Doc): Problem[] {
  const out: Problem[] = [];
  const walkExpr = (x: Expr): void => {
    if (x.k === "bin") {
      if (["==", "!="].includes(x.op))
        for (const [p, l] of [
          [x.a, x.b],
          [x.b, x.a],
        ] as const) {
          if (p.k !== "path" || l.k !== "lit" || p.p[0] !== "input" || p.p.length !== 2) continue;
          const declared = doc.inputs?.[p.p[1] as string]?.type;
          const lit = litType(l.v);
          if (!declared || !lit || declared === lit || !["bool", "number", "text"].includes(declared)) continue;
          out.push({
            path: where,
            code: "compare",
            message: `input.${p.p[1]} is a ${declared}, compared here with the ${lit} ${JSON.stringify(l.v)}: they're never equal`,
            level: "warning",
            fix: `compare it with a ${declared}${declared === "bool" ? " (true or false, unquoted), or use it on its own" : ""}`,
          });
        }
      walkExpr(x.a);
      walkExpr(x.b);
    } else if (x.k === "not" || x.k === "neg") walkExpr(x.e);
    else if (x.k === "list") x.items.forEach(walkExpr);
    else if (x.k === "call") x.args.forEach(walkExpr);
  };
  walkExpr(e);
  return out;
}

const templateProblems = (where: string, t: string, i: Info, info: Map<string, Info>, doc: Doc): Problem[] =>
  refProblems(where, templatePaths(t), i, info, doc);

/** A cycle among one graph's nodes, by their `after`, or null. */
function findCycle(nodes: Info[]): { ids: string[]; path: string } | null {
  const by = new Map(nodes.map((n) => [n.id, n]));
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const visit = (id: string): string[] | null => {
    if (state.get(id) === 2) return null;
    if (state.get(id) === 1) return [...stack.slice(stack.indexOf(id)), id];
    state.set(id, 1);
    stack.push(id);
    for (const p of by.get(id)?.node.after ?? []) {
      const s = splitPort(p)?.node;
      if (s && by.has(s)) {
        const c = visit(s);
        if (c) return c;
      }
    }
    stack.pop();
    state.set(id, 2);
    return null;
  };
  for (const n of nodes) {
    const c = visit(n.id);
    if (c) return { ids: c.reverse(), path: by.get(c[0] as string)?.path ?? "nodes" };
  }
  return null;
}
