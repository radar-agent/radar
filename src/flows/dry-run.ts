// `radar flow dry-run`: a version run on recorded or given inputs with nothing reaching outside Radar (docs/plans/
// workflow-language.md, "Trying before it's live"), so the lead sees the path a change would take before it spends
// anything. It runs the real engine on a database of its own in memory, holding only the workflows' versions: a node
// whose type is pure runs for real; every other node ends at once instead, by what the node ended by in the run it
// replays (`--replay`), by the outcome it's told to assume (`--assume node=outcome`), or else by its first declared
// result or first outcome that isn't an error. Nothing is filed, asked, run or sent, and the run is gone when it ends.

import { type Actor, type Db, openDb } from "../data/db.ts";
import type { Home } from "../lib/home.ts";
import { type Node, type Problem, walk as walkNodes } from "../lib/workflow-doc.ts";
import { errorsOf } from "../nodes/check.ts";
import { eventType } from "../nodes/events.ts";
import { type Ended, type ExecCtx, itemType, type NodeType, nodeType, outcomesOf, outputsOf } from "../nodes/types.ts";
import { LOOP_DEFAULTS, LOOP_RULES } from "../tasks/loop.ts";
import * as aliases from "./data/wf-aliases.ts";
import * as execs from "./data/wf-execs.ts";
import * as runs from "./data/wf-runs.ts";
import * as versions from "./data/wf-versions.ts";
import { type Decided, type LoopPath, loopPath } from "./loop-path.ts";
import { advanceAll, setDry, startRun } from "./run.ts";
import { checkDoc, FlowError, liveVersion } from "./store.ts";

export type DryStep = { node: string; scope: string; outcome: string | null; how: "ran" | "replayed" | "assumed" | "guessed" };

export type DryResult = {
  workflow: string;
  version: number;
  /** The end it reached, or null when it didn't. */
  end: string | null;
  /** Why it stopped short of an end. */
  stuck: string | null;
  steps: DryStep[];
  problems: Problem[];
  /** With `--ticket`: the path its development loop took, and whether this version walks it. */
  ticket?: { path: LoopPath; same: boolean; why: string | null };
};

/** A value for an output nobody recorded, by its type: one a template can show. A list holds one stand-in item, so a
 *  map over it walks its graph once; a json object has each of the fields it declares. */
function stand(type: string, name: string, fields: string[] = []): unknown {
  const item = itemType(type);
  if (item !== null) return [stand(item, `${name} 1`, fields)];
  if (type === "json") return Object.fromEntries(fields.map((f) => [f, `(${name}.${f})`]));
  return type === "number" ? 0 : type === "bool" ? false : `(${name})`;
}

/** A trigger's outputs nobody recorded: each by its type, and for a typed event one with every field its type
 *  declares, so the nodes after it read a value. */
function standTrigger(n: Node): Record<string, unknown> {
  const t = nodeType(n.type);
  if (!t) return {};
  const outs = Object.fromEntries(outputsOf(t, n).map((p) => [p.name, stand(p.type, p.name, p.fields)]));
  const ev = eventType(String((n.params as { event?: unknown } | undefined)?.event ?? ""));
  if (!ev || !("event" in outs)) return outs;
  const field = (k: string, sc: { type?: unknown }): unknown =>
    sc.type === "array" ? [] : sc.type === "number" || sc.type === "integer" ? 0 : sc.type === "boolean" ? false : `(event.data.${k})`;
  const data = Object.fromEntries(Object.entries(ev.data.properties).map(([k, sc]) => [k, field(k, sc as { type?: unknown })]));
  return {
    ...outs,
    event: { id: "(event.id)", source: "(event.source)", type: ev.type, subject: "(event.subject)", time: "(event.time)", data },
  };
}

const MAX_PASSES = 50;

export function dryRun(
  c: { db: Db; home: Home },
  actor: Actor,
  name: string,
  o: {
    version?: number;
    replay?: string;
    ticket?: string;
    assume?: Record<string, string>;
    input?: Record<string, unknown>;
    title?: string;
  } = {},
): DryResult {
  const chosen = o.version !== undefined ? liveVersion(c.db, name, o.version) : versions.latest(c.db, name);
  if (!chosen?.doc) throw new FlowError(`no workflow ${name}${o.version ? ` at version ${o.version}` : ""} (radar flow)`);
  const doc = chosen.doc;
  const problems = checkDoc(c.db, c.home, name, doc);
  const replayed = o.replay ? runs.get(c.db, o.replay) : null;
  if (o.replay && !replayed) throw new FlowError(`no run ${o.replay} (radar flow runs)`);
  if (replayed && replayed.workflow !== name) throw new FlowError(`${o.replay} is a run of ${replayed.workflow}, not ${name}`);
  const path = o.ticket ? loopPath(c.db, o.ticket) : null;
  if (o.ticket && !path) throw new FlowError(`no ticket ${o.ticket}`);
  if (o.ticket && o.replay) throw new FlowError("--replay or --ticket, not both");
  if (errorsOf(problems).length)
    return { workflow: name, version: chosen.version, end: null, stuck: "it doesn't check", steps: [], problems };

  // What each node ended by in the replayed run, in the order it ran, to hand out in the same order.
  const recorded = new Map<string, execs.ExecRow[]>();
  for (const e of replayed ? execs.ofRun(c.db, replayed.id) : [])
    if (e.outcome && e.status === "ended") recorded.set(e.node, [...(recorded.get(e.node) ?? []), e]);
  // A ticket's loop: what each node type ended by in the order the ticket's events show, handed out by type.
  const byType = new Map<string, { outcome: string; decide?: Decided }[]>();
  for (const st of path?.steps ?? []) byType.set(st.type, [...(byType.get(st.type) ?? []), st]);
  // A decision the ticket's loop made is made again by this version's node, with its own limits.
  const decided = (st: { outcome: string; decide?: Decided }, n: Node): string => {
    if (!st.decide) return st.outcome;
    const p = { ...LOOP_DEFAULTS[st.decide.at], ...(st.decide.set ?? {}), ...(n.params ?? {}) };
    return (LOOP_RULES[st.decide.at] as (f: unknown, p: unknown) => string)(st.decide.facts, p);
  };
  const typeOf = (id: string): string => {
    for (const w of walkNodes(doc.nodes)) if (w.id === id) return w.node.type.split("@")[0] as string;
    return "";
  };
  let short: string | null = null;
  const how = new Map<number, DryStep["how"]>();

  const mem = openDb(":memory:");
  try {
    for (const v of versions.table.list(c.db)) versions.table.insert(mem, v);
    for (const w of versions.names(c.db)) for (const a of aliases.of(c.db, w)) aliases.set(mem, a);
    setDry(mem, (x: ExecCtx, t: NodeType, n: Node): Ended | null => {
      if (t.effects.every((e) => e === "pure") || t.kind === "sub-workflow") {
        how.set(x.node.exec, "ran");
        return null;
      }
      const forced = o.assume?.[x.node.id];
      const was = recorded.get(x.node.id)?.shift();
      const step = path && !forced ? byType.get(typeOf(x.node.id))?.shift() : undefined;
      const took = step ? decided(step, n) : undefined;
      if (step && took !== step.outcome && !short) short = `${x.node.id} decides ${took} where ${o.ticket}'s loop chose ${step.outcome}`;
      if (path && !forced && took === undefined && !short && !t.trigger)
        short = `${x.node.id} ran where ${o.ticket} has nothing more for a ${typeOf(x.node.id)}`;
      const outcome =
        forced ?? was?.outcome ?? took ?? n.outcomes?.[0] ?? outcomesOf(t, n, { doc }).find((oc) => !oc.error)?.name ?? "done";
      how.set(x.node.exec, forced ? "assumed" : was || took !== undefined ? "replayed" : "guessed");
      const outputs =
        was && !forced
          ? was.outputs
          : Object.fromEntries(outputsOf(t, n).map((p) => [p.name, stand(p.type, `${x.node.id}.${p.name}`, p.fields)]));
      return { outcome, outputs, handoff: `(dry run: ${x.node.id} ${outcome})` };
    });
    const mc = { db: mem, home: c.home };
    // A run of a workflow that only starts from its triggers starts at the trigger the replayed run started at, or its
    // first, handing on the inputs given.
    const manual = Object.values(doc.nodes).some((n) => nodeType(n.type)?.trigger?.manual);
    const first = Object.entries(doc.nodes).find(([, n]) => nodeType(n.type)?.trigger)?.[0];
    const trigger = replayed?.trigger
      ? { node: replayed.trigger, outputs: execs.ofRun(c.db, replayed.id).find((e) => e.node === replayed.trigger)?.outputs ?? {} }
      : path && first
        ? { node: first, outputs: { ...path.trigger, ...(o.input ?? {}) } }
        : !manual && first
          ? { node: first, outputs: { ...standTrigger(doc.nodes[first] as Node), ...(o.input ?? {}) } }
          : null;
    const r = startRun(mc, actor, name, {
      ...(trigger ? { trigger } : {}),
      title: o.title ?? replayed?.title ?? (o.ticket ? `${o.ticket}'s loop` : "a dry run"),
      version: chosen.version,
      input: { ...(replayed?.input ?? {}), ...(o.input ?? {}) },
      ...(replayed?.repo ? { repo: replayed.repo } : {}),
    });
    for (let i = 0; i < MAX_PASSES && runs.get(mem, r.id)?.status === "running"; i++) if (!advanceAll(mc)) break;
    const end = runs.get(mem, r.id) as runs.RunRow;
    const steps = execs
      .ofRun(mem, r.id)
      .filter((e) => e.status !== "skipped")
      .map((e) => ({ node: e.node, scope: e.scope, outcome: e.outcome, how: how.get(e.id) ?? "ran" }));
    const ended = end.status === "ended" ? end.ended_by : null;
    const left = [...byType.entries()].flatMap(([type, outs]) => outs.map((st) => `${type} ${st.outcome}`));
    const why = !path
      ? null
      : (short ??
        (left.length
          ? `it ended before ${o.ticket}'s ${left.slice(0, 3).join(", ")}`
          : path.end && ended !== path.end
            ? `it ends at ${ended ?? "nothing"}, where ${o.ticket} reached ${path.end}`
            : null));
    return {
      workflow: name,
      version: chosen.version,
      end: ended,
      stuck: end.status === "ended" ? null : (end.why ?? `still ${end.status} after ${MAX_PASSES} passes (a wait on a time?)`),
      steps,
      problems,
      ...(path ? { ticket: { path, same: why === null, why } } : {}),
    };
  } finally {
    setDry(mem, null);
    mem.close();
  }
}

export function dryRunText(d: DryResult, replay?: string): string {
  const t = d.ticket;
  const verdict = t
    ? t.same
      ? `It walks the path ${t.path.ticket}'s loop took (${t.path.steps.length} steps${t.path.end ? `, to ${t.path.end}` : ""}).`
      : `It leaves the path ${t.path.ticket}'s loop took: ${t.why}.`
    : null;
  const lines = d.steps.map(
    (s) => `  ${`${s.scope ? `${s.scope}/` : ""}${s.node}`.padEnd(28)} ${(s.outcome ?? "…").padEnd(12)} ${s.how === "ran" ? "" : s.how}`,
  );
  return `${[
    `${d.workflow} v${d.version}, dry${replay ? ` on ${replay}'s inputs` : t ? ` on ${t.path.ticket}'s recorded loop` : ""}: ${d.end ? `ends at ${d.end}` : `doesn't end: ${d.stuck}`}`,
    ...(lines.length ? ["", ...lines] : []),
    ...(verdict ? ["", verdict] : []),
    "",
    "replayed: what it ended by in that run (or the ticket's events); assumed: --assume; guessed: its first result, nothing recorded. Nothing was filed, asked, run or sent.",
  ].join("\n")}\n`;
}
