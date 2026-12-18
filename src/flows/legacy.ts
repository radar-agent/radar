// Flows saved in the step format (flow_versions, before workflow/1) become workflows: each flow's newest version is
// converted to a document, checked like any save, and saved as version 1 of a workflow of the same name, by the
// conductor, with what couldn't be carried over said in its why. A step becomes a node (a ticket an agent node, a flow
// a workflow node, a question an ask node, branches a group), and each `on` exit becomes an `after` on the node it led
// to. A flow that steps back to an earlier step (a cycle) can't be one graph: it isn't converted, and the lead hears it
// to rewrite it with a core/loop. Runs under way in the step format are stopped, and the lead hears that too.

import { type Db, event, tx } from "../data/db.ts";
import type { Home } from "../lib/home.ts";
import { nowMs } from "../lib/time.ts";
import { type Doc, FORMAT, type Node } from "../lib/workflow-doc.ts";
import { errorsOf, problemText } from "../nodes/check.ts";
import { PR_WORK, TICKET_WORK } from "../prs/work-types.ts";
import * as oldRuns from "./data/flow-runs.ts";
import type { Branch, FlowBody, Step } from "./data/flow-versions.ts";
import * as old from "./data/flow-versions.ts";
import * as aliases from "./data/wf-aliases.ts";
import * as versions from "./data/wf-versions.ts";
import { checkDoc, LIVE } from "./store.ts";

const END = "end:";
const OTHERWISE = "otherwise";
const EARLY = [...TICKET_WORK.states, ...PR_WORK.states].map((s) => s.id).filter((s) => s !== "done" && s !== "cancelled");
const KIND: Record<string, string> = { string: "text", number: "number", boolean: "bool", list: "list" };

/** An id the new format takes: lowercase letters, digits and dashes, from a letter. */
const idOf = (s: string): string => {
  const x = s
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .slice(0, 40);
  return x || "step";
};

/** Old templates in the new paths: `{title}` is `{run.title}`, `{steps.a.b}` is `{a.b}`. */
export function template(t: string): string {
  return t.replace(/\{([a-z][a-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*)\}/g, (_m, ref: string) => {
    const p = ref.split(".");
    if (p[0] === "title" || p[0] === "brief") return `{run.${p[0]}}`;
    if (p[0] === "steps") return `{${[idOf(p[1] ?? ""), ...p.slice(2)].join(".")}}`;
    return `{${ref}}`;
  });
}

/** A `where` of an old trigger as an expression over `event`. */
function whereExpr(where: Record<string, string | string[]>): string {
  const one = (k: string, w: string) => {
    const field = k === "labels" ? null : `event.${k}`;
    if (w.startsWith("~"))
      return field ? `matches(${field}, ${JSON.stringify(w.slice(1))})` : `matches(text(event.labels), ${JSON.stringify(w.slice(1))})`;
    return field ? `${field} == ${JSON.stringify(w)}` : `${JSON.stringify(w)} in event.labels`;
  };
  return Object.entries(where)
    .map(([k, v]) => (Array.isArray(v) ? `(${v.map((w) => one(k, w)).join(" or ")})` : one(k, v)))
    .join(" and ");
}

/** The node a ticket or flow (a step, or a branch) becomes. */
function workNode(s: Branch & { title?: string }, notes: string[], where: string): Node {
  if (s.flow)
    return {
      type: "core/workflow@1",
      ...(s.title ? { title: s.title } : {}),
      params: { workflow: s.flow },
      ...(s.input && Object.keys(s.input).length
        ? { inputs: Object.fromEntries(Object.entries(s.input).map(([k, v]) => [k, { template: template(v) }])) }
        : {}),
    };
  const t = s.ticket as NonNullable<Branch["ticket"]>;
  const n: Node = {
    type: "core/agent@1",
    ...(s.title ? { title: s.title } : {}),
    params: {
      title: template(t.title),
      ...(t.brief ? { brief: template(t.brief) } : {}),
      ...(t.role ? { role: t.role } : {}),
      ...(t.stage ? { stage: t.stage } : {}),
      ...(t.repo !== undefined ? { repo: t.repo === null ? null : template(t.repo) } : {}),
      ...(t.labels?.length ? { labels: t.labels } : {}),
    },
  };
  if (s.results?.length) n.outcomes = s.results.map(idOf);
  if (s.output && Object.keys(s.output).length)
    n.outputs = Object.fromEntries(Object.entries(s.output).map(([k, v]) => [k, { type: KIND[v] ?? "text" }]));
  if (!t.title) notes.push(`${where} had no title`);
  return n;
}

/** The outcomes a converted node ends by, in the order its old exits listed them. */
function outcomesOfStep(n: Node, s: Step, flows: Map<string, FlowBody>): string[] {
  if (n.type === "core/agent@1")
    return [
      "done",
      "cancelled",
      ...((n.params?.on as string[]) ?? []),
      ...(n.outcomes ?? []),
      ...(n.outputs ? ["no-output"] : []),
      ...(s.timeout ? ["timed-out"] : []),
    ];
  if (n.type === "core/workflow@1")
    return [...endsOfBody(flows.get(String(n.params?.workflow)) ?? null), "stuck", "stopped", ...(s.timeout ? ["timed-out"] : [])];
  if (n.type === "core/ask@1") return [...(s.ask?.options ?? []).map((o) => idOf(o.state)), "answered", "withdrawn", "timed-out"];
  return Object.keys(n.exits ?? {});
}

const endsOfBody = (b: FlowBody | null): string[] =>
  b
    ? [
        ...new Set(
          Object.values(b.steps).flatMap((s) =>
            Object.values(s.on)
              .filter((t) => t.startsWith(END))
              .map((t) => idOf(t.slice(END.length))),
          ),
        ),
      ]
    : [];

/** Converts one flow to a document; throws with why it can't be. */
export function convert(_name: string, b: FlowBody, flows: Map<string, FlowBody>): { doc: Doc; notes: string[] } {
  const notes: string[] = [];
  const ids = new Map(Object.keys(b.steps).map((k) => [k, idOf(k)]));
  const nodes: Record<string, Node> = {};
  const ends: Record<string, string[]> = {};
  const triggers = b.triggers ?? [];
  const startId = [...ids.values()].includes("start") ? "by-hand" : "start";
  nodes[startId] = { type: "core/start@1" };
  triggers.forEach((tr, i) => {
    const id = `trigger-${i + 1}`;
    const max = tr.max !== undefined ? { max: tr.max } : {};
    nodes[id] = tr.schedule
      ? { type: "core/schedule@1", params: { ...tr.schedule, title: template(tr.title), ...max } }
      : {
          type: "core/event@1",
          params: {
            event: tr.event ?? "",
            ...(tr.where && Object.keys(tr.where).length ? { where: whereExpr(tr.where) } : {}),
            title: template(tr.title),
            ...max,
          },
        };
    if (tr.brief || tr.input || tr.repo || tr.stream)
      notes.push(`trigger ${i + 1}'s brief, input, repo and stream aren't carried over: a trigger gives its run a title`);
  });
  const firsts = [`${startId}.fired`, ...triggers.map((_, i) => `trigger-${i + 1}.fired`)];

  // Each step's node.
  for (const [k, s] of Object.entries(b.steps)) {
    const id = ids.get(k) as string;
    let n: Node;
    if (s.ask) {
      n = {
        type: "core/ask@1",
        ...(s.title ? { title: s.title } : {}),
        params: {
          question: template(s.ask.question),
          ...(s.ask.why ? { why: template(s.ask.why) } : {}),
          options: s.ask.options.map((o) => ({
            outcome: idOf(o.state),
            choice: o.choice,
            ...(o.cost ? { cost: o.cost } : {}),
            ...(o.risk ? { risk: o.risk } : {}),
          })),
          ...(s.ask.recommend ? { recommend: idOf(s.ask.recommend) } : {}),
          ...(s.ask.for ? { for: s.ask.for } : {}),
        },
      };
    } else if (s.parallel) {
      const inner: Record<string, Node> = {};
      const exits: Record<string, string[]> = {};
      const branches = Object.keys(s.parallel).map(idOf);
      for (const [bn, br] of Object.entries(s.parallel)) inner[idOf(bn)] = workNode(br, notes, `${k}.${bn}`);
      const alls: { exit: string; state: string }[] = [];
      for (const state of Object.keys(s.on)) {
        const [who, st] = state.includes(":") ? (state.split(":", 2) as [string, string]) : ["", state];
        const exit = idOf(state.replace(":", "-"));
        if (who === "any") exits[exit] = branches.map((x) => `${x}.${idOf(st)}`);
        else if (who === "all") alls.push({ exit, state: idOf(st) });
        else if (who && st !== "over") exits[exit] = [`${idOf(who)}.${idOf(st)}`];
        else if (state !== OTHERWISE) notes.push(`${k}'s exit ${state} isn't carried over`);
      }
      if (alls.length) {
        const outs = branches.flatMap((x) => outcomesOfStep(inner[x] as Node, {} as Step, flows).map((o) => `${x}.${o}`));
        inner["all-ended"] = {
          type: "core/switch@1",
          params: {
            cases: alls.map((a) => ({
              outcome: a.exit,
              when: branches.map((x) => `${x}.outcome == ${JSON.stringify(a.state)}`).join(" and "),
            })),
          },
          after: outs,
          join: "all",
        };
        for (const a of alls) exits[a.exit] = [`all-ended.${a.exit}`];
      }
      n = { type: "core/group@1", ...(s.title ? { title: s.title } : {}), nodes: inner, exits };
    } else n = workNode(s, notes, k);
    const early = Object.keys(s.on).filter((x) => EARLY.includes(x) && n.type === "core/agent@1");
    if (early.length) n.params = { ...n.params, on: early };
    if (s.timeout) n.policy = { ...(n.policy ?? {}), timeout: s.timeout };
    if (s.retry) n.policy = { ...(n.policy ?? {}), retry: { max: Math.min(s.retry.max, 5), on: s.retry.on.map(idOf) } };
    if (s.maxVisits) notes.push(`${k}'s maxVisits isn't carried over: a step visited again is a loop now`);
    nodes[id] = n;
  }

  // Each exit, as an `after` on the node it leads to, or an end.
  for (const [k, s] of Object.entries(b.steps)) {
    const id = ids.get(k) as string;
    const n = nodes[id] as Node;
    const all = outcomesOfStep(n, s, flows);
    const routed = new Set<string>();
    for (const [state, to] of Object.entries(s.on)) {
      const outs =
        state === OTHERWISE
          ? all.filter((o) => !routed.has(o) && !Object.keys(s.on).some((x) => idOf(x.replace(":", "-")) === o))
          : [n.type === "core/group@1" ? idOf(state.replace(":", "-")) : idOf(state)];
      if (state === "limit") {
        notes.push(`${k}'s limit exit isn't carried over`);
        continue;
      }
      for (const o of outs) {
        routed.add(o);
        const port = `${id}.${o}`;
        if (to.startsWith(END)) (ends[idOf(to.slice(END.length))] ??= []).push(port);
        else {
          const target = nodes[ids.get(to) ?? ""];
          if (!target) throw new Error(`${k} leads to ${to}, which isn't a step`);
          target.after = [...(target.after ?? []), port];
        }
      }
    }
  }
  const first = nodes[ids.get(b.start) ?? ""];
  if (!first) throw new Error(`it starts at ${b.start}, which isn't a step`);
  first.after = [...firsts, ...(first.after ?? [])];
  if (b.maxSteps && b.maxSteps > 50) notes.push(`its maxSteps ${b.maxSteps} is held to 50`);
  const doc: Doc = {
    radar: FORMAT,
    title: b.title,
    ...(b.about ? { about: b.about } : {}),
    ...(b.inputs && Object.keys(b.inputs).length
      ? {
          inputs: Object.fromEntries(
            Object.entries(b.inputs).map(([k, v]) => [
              k,
              { type: "text", ...(v.about ? { about: v.about } : {}), ...(v.default !== undefined ? { default: v.default } : {}) },
            ]),
          ),
        }
      : {}),
    nodes,
    ends,
    ...(b.maxSteps ? { limits: { steps: Math.min(b.maxSteps, 50) } } : {}),
  };
  return { doc, notes };
}

/** Converts every flow not converted yet, and stops runs still going in the step format; returns the names converted.
 *  Cheap when there's nothing to do: it reads the old tables' newest versions only. */
export function convertLegacy(db: Db, home: Home): string[] {
  const done: string[] = [];
  const newest = old.newest(db).filter((v) => v.body && !versions.latest(db, v.name));
  for (const r of oldRuns.running(db))
    tx(db, () => {
      oldRuns.patch(db, r.id, { status: "stopped", why: "flows became workflows: start it again as a workflow run", ended_at: nowMs() });
      event(db, "conductor", "flow_legacy_stopped", null, { run: r.id, flow: r.flow, title: r.title });
    });
  if (!newest.length) return done;
  const bodies = new Map(old.newest(db).flatMap((v) => (v.body ? [[v.name, v.body] as const] : [])));
  // A flow that runs another converts after it, so its workflow node can read the other's ends.
  const pending = [...newest];
  for (let pass = 0; pass < pending.length + 1 && pending.length; pass++)
    for (const v of [...pending]) {
      const body = v.body as FlowBody;
      const needs = Object.values(body.steps)
        .flatMap((s) => [s.flow, ...Object.values(s.parallel ?? {}).map((b) => b.flow)])
        .filter((x): x is string => Boolean(x));
      if (needs.some((x) => pending.some((p) => p.name === x && p !== v))) continue;
      pending.splice(pending.indexOf(v), 1);
      let why: string;
      try {
        const { doc, notes } = convert(v.name, body, bodies);
        const bad = errorsOf(checkDoc(db, home, v.name, doc));
        if (bad.length) throw new Error(problemText(bad));
        tx(db, () => {
          why = `Converted from the flow format (its v${v.version}, by ${v.by}: ${v.why})${notes.length ? `. Not carried over: ${notes.join("; ")}` : ""}`;
          versions.insert(db, { name: v.name, version: 1, doc, by: v.by, at: nowMs(), why, parent: null });
          aliases.set(db, { name: v.name, alias: LIVE, version: 1, by: "conductor", at: nowMs() });
          event(db, "conductor", "flow_converted", null, { name: v.name, from: v.version, notes });
        });
        done.push(v.name);
      } catch (e) {
        event(db, "conductor", "flow_convert_failed", null, { name: v.name, version: v.version, why: (e as Error).message });
        // Kept as version 1 with no document, so it isn't tried again each pass; the old versions stay.
        versions.insert(db, {
          name: v.name,
          version: 1,
          doc: null,
          by: "conductor",
          at: nowMs(),
          why: `Not converted from the flow format: ${(e as Error).message}`,
          parent: null,
        });
      }
    }
  return done;
}
