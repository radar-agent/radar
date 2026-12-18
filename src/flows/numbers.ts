// A workflow's numbers (docs/plans/workflow-language.md, "How agents build, measure and improve workflows"), read from
// its runs and their node runs: how its runs end, the goal's metric and guardrails, and for each node how often it
// ran, the outcomes it ended by, how long it took, what its tickets cost and how often its contract held. Nodes are
// counted by id across versions, so a node's numbers follow it through every change.

import type { Db } from "../data/db.ts";
import { nowMs } from "../lib/time.ts";
import { type Doc, type Metric, splitPort, walk } from "../lib/workflow-doc.ts";
import * as execs from "./data/wf-execs.ts";
import type { RunRow } from "./data/wf-runs.ts";
import * as runs from "./data/wf-runs.ts";

const DAY = 86_400_000;

export type NodeNumbers = {
  node: string;
  ran: number;
  outcomes: Record<string, number>;
  /** Median minutes from start to end. */
  minutes: number | null;
  /** Dollars its tickets cost, in all. */
  cost: number;
  /** The share of its runs whose contract held, when it has one. */
  contract: number | null;
};

/** One edge: an outcome of a node and where it leads (nodes, `end:<name>`, or a scope's `exit:<name>`), how often it
 *  was taken, and its share of its node's runs. A loop's `again` counts the rounds after the first. */
export type EdgeNumbers = { from: string; to: string[]; taken: number; share: number | null };

export type MetricValue = {
  name: string;
  value: number | null;
  share: boolean;
  want: "high" | "low";
  target?: number;
  limit?: number;
  ok: boolean | null;
};

export type Numbers = {
  workflow: string;
  since: number;
  runs: number;
  ends: Record<string, number>;
  stuck: number;
  stopped: number;
  running: number;
  /** Median minutes of the runs that ended. */
  minutes: number | null;
  cost: number;
  versions: Record<number, number>;
  metric: MetricValue | null;
  guardrails: MetricValue[];
  nodes: NodeNumbers[];
  edges: EdgeNumbers[];
};

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
};

/** A metric over finished runs: the share ending at its ends, or the median of its measure (minutes, cost) a run. */
function metricOf(m: Metric, done: RunRow[], runCost: Map<string, number>): MetricValue {
  let value: number | null = null;
  const share = Boolean(m.ends?.length);
  if (share)
    value = done.length ? done.filter((r) => r.status === "ended" && m.ends?.includes(String(r.ended_by))).length / done.length : null;
  else if (m.measure === "minutes")
    value = median(done.flatMap((r) => (r.status === "ended" && r.ended_at ? [(r.ended_at - r.started_at) / 60_000] : [])));
  else if (m.measure === "cost") value = median(done.map((r) => runCost.get(r.id) ?? 0));
  const bound = m.target ?? m.limit;
  const ok = value === null || bound === undefined ? null : m.want === "high" ? value >= bound : value <= bound;
  return {
    name: m.name,
    value,
    share,
    want: m.want,
    ...(m.target !== undefined ? { target: m.target } : {}),
    ...(m.limit !== undefined ? { limit: m.limit } : {}),
    ok,
  };
}

/** Each outcome something follows, with how often it was taken. */
function edgesOf(doc: Doc, nodes: NodeNumbers[], rows: execs.ExecRow[]): EdgeNumbers[] {
  const to = new Map<string, string[]>();
  const add = (port: string, target: string) => to.set(port, [...(to.get(port) ?? []), target]);
  for (const w of walk(doc.nodes)) {
    for (const a of w.node.after ?? []) add(a, w.id);
    for (const [exit, ports] of Object.entries(w.node.exits ?? {})) for (const p of ports) add(p, `exit:${exit}`);
  }
  for (const [end, ports] of Object.entries(doc.ends)) for (const p of ports) add(p, `end:${end}`);
  const byId = new Map(nodes.map((x) => [x.node, x]));
  const out: EdgeNumbers[] = [];
  for (const [port, targets] of to) {
    const sp = splitPort(port);
    if (!sp) continue;
    const n = byId.get(sp.node);
    if (targets.every((t) => t === "exit:again")) continue;
    const taken = n?.outcomes[sp.port] ?? 0;
    out.push({ from: port, to: targets, taken, share: n?.ran ? taken / n.ran : null });
  }
  for (const w of walk(doc.nodes)) {
    if (!w.node.exits?.again) continue;
    // A loop's rounds are the scopes its nodes ran in: `fix-loop#2`, or `outer#1/fix-loop#2` inside another scope.
    const mark = new RegExp(`(?:^|/)${w.id}#(\\d+)`);
    const rounds = new Set<string>();
    let first = 0;
    for (const e of rows) {
      const m = mark.exec(e.scope);
      if (!m) continue;
      const key = `${e.run}/${e.scope.slice(0, m.index + m[0].length)}`;
      if (rounds.has(key)) continue;
      rounds.add(key);
      if (m[1] === "1") first++;
    }
    out.push({
      from: `${w.id}.again`,
      to: [w.id],
      taken: rounds.size - first,
      share: rounds.size ? (rounds.size - first) / rounds.size : null,
    });
  }
  return out;
}

/** The numbers of `workflow` over its runs since `days` ago (30 unless it says), and with `version` only that
 *  version's runs. */
export function numbersOf(db: Db, workflow: string, doc: Doc | null, o: { days?: number; since?: number; version?: number } = {}): Numbers {
  const since = o.since ?? nowMs() - (o.days ?? 30) * DAY;
  const all = runs.since(db, workflow, since);
  const rs = o.version !== undefined ? all.filter((r) => r.version === o.version) : all;
  const ids = rs.map((r) => r.id);
  const rows = execs.ofRuns(db, ids);
  const cost = execs.costs(db, ids);
  const runCost = new Map<string, number>();
  for (const e of rows) runCost.set(e.run, (runCost.get(e.run) ?? 0) + (cost.get(e.id) ?? 0));
  const ends: Record<string, number> = {};
  for (const r of rs) if (r.status === "ended") ends[String(r.ended_by)] = (ends[String(r.ended_by)] ?? 0) + 1;
  const versions: Record<number, number> = {};
  for (const r of rs) versions[r.version] = (versions[r.version] ?? 0) + 1;
  const done = rs.filter((r) => r.status !== "running");
  const byNode = new Map<string, typeof rows>();
  for (const e of rows) if (e.status === "ended" || e.status === "cancelled") byNode.set(e.node, [...(byNode.get(e.node) ?? []), e]);
  const order = doc ? Object.keys(doc.nodes) : [];
  const nodeIds = [...new Set([...order.filter((id) => byNode.has(id)), ...byNode.keys()])];
  const nodes = nodeIds.map((id) => {
    const es = byNode.get(id) ?? [];
    const outcomes: Record<string, number> = {};
    for (const e of es) outcomes[e.outcome ?? "cancelled"] = (outcomes[e.outcome ?? "cancelled"] ?? 0) + 1;
    const checked = es.filter((e) => e.contract !== null);
    return {
      node: id,
      ran: es.length,
      outcomes,
      minutes: median(es.flatMap((e) => (e.ended_at === null ? [] : [(e.ended_at - e.started_at) / 60_000]))),
      cost: es.reduce((a, e) => a + (cost.get(e.id) ?? 0), 0),
      contract: checked.length ? checked.filter((e) => (e.contract ?? []).length === 0).length / checked.length : null,
    };
  });
  return {
    workflow,
    since,
    runs: rs.length,
    ends,
    stuck: rs.filter((r) => r.status === "stuck").length,
    stopped: rs.filter((r) => r.status === "stopped").length,
    running: rs.filter((r) => r.status === "running").length,
    minutes: median(rs.flatMap((r) => (r.status === "ended" && r.ended_at ? [(r.ended_at - r.started_at) / 60_000] : []))),
    cost: [...runCost.values()].reduce((a, b) => a + b, 0),
    versions,
    metric: doc?.goal?.metric ? metricOf(doc.goal.metric, done, runCost) : null,
    guardrails: (doc?.goal?.guardrails ?? []).map((g) => metricOf(g, done, runCost)),
    nodes,
    edges: doc ? edgesOf(doc, nodes, rows) : [],
  };
}

const pct = (share: number) => `${Math.round(share * 100)}%`;
const money = (n: number) => (n >= 1 ? `$${n.toFixed(2)}` : `$${n.toFixed(3)}`);
const mins = (m: number | null) => (m === null ? "–" : m < 90 ? `${Math.round(m)}m` : `${(m / 60).toFixed(1)}h`);

/** Words beside each node in the text view: `12 runs: bug 31% question 58% noise 11% · 4m · $0.48 in all`. */
export function nodeNotes(n: Numbers): Record<string, string> {
  return Object.fromEntries(
    n.nodes.map((x) => [
      x.node,
      [
        `${x.ran} run${x.ran === 1 ? "" : "s"}: ${Object.entries(x.outcomes)
          .sort((a, b) => b[1] - a[1])
          .map(([o, c]) => `${o} ${pct(c / x.ran)}`)
          .join(" ")}`,
        mins(x.minutes),
        ...(x.cost ? [`${money(x.cost)} in all`] : []),
        ...(x.contract !== null ? [`contract ${pct(x.contract)}`] : []),
      ].join(" · "),
    ]),
  );
}

const val = (m: MetricValue, v: number) => (m.share ? pct(v) : String(Math.round(v * 100) / 100));

const metricText = (m: MetricValue) =>
  `${m.name}: ${m.value === null ? "no finished runs yet" : val(m, m.value)}${m.target !== undefined ? `, target ${val(m, m.target)}` : ""}${m.limit !== undefined ? `, limit ${val(m, m.limit)}` : ""}${m.ok === null ? "" : m.ok ? " (met)" : " (missed)"}`;

/** Each edge taken, most first: `triage.bug → fix  12 (31%)`; a loop's again is rework. */
export const edgeLines = (edges: EdgeNumbers[]): string[] =>
  [...edges]
    .filter((e) => e.taken)
    .sort((a, b) => b.taken - a.taken)
    .map(
      (e) =>
        `  ${`${e.from} → ${e.to.join(", ")}`.padEnd(36)} ${e.taken}${e.share !== null ? ` (${pct(e.share)}${e.from.endsWith(".again") ? " of rounds: rework" : ""})` : ""}`,
    );

export function numbersText(n: Numbers): string {
  const days = Math.round((nowMs() - n.since) / DAY);
  if (!n.runs) return `${n.workflow}: no runs in the last ${days} days.\n`;
  return `${[
    `${n.workflow}: ${n.runs} run${n.runs === 1 ? "" : "s"} in the last ${days} days (${Object.entries(n.versions)
      .map(([v, c]) => `v${v}: ${c}`)
      .join(", ")})`,
    `  ended: ${
      Object.entries(n.ends)
        .map(([e, c]) => `${e} ${c}`)
        .join(", ") || "none"
    }; stuck ${n.stuck}; stopped ${n.stopped}; running ${n.running}`,
    `  median ${mins(n.minutes)} a run; ${money(n.cost)} in all`,
    ...(n.metric ? [`  goal ${metricText(n.metric)}`] : []),
    ...n.guardrails.map((g) => `  guardrail ${metricText(g)}`),
    "",
    ...Object.entries(nodeNotes(n)).map(([id, t]) => `  ${id.padEnd(20)} ${t}`),
    ...(n.edges.some((e) => e.taken) ? ["", "Edges taken:", ...edgeLines(n.edges)] : []),
  ].join("\n")}\n`;
}
