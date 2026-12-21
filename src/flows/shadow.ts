// The development loop's two answers (docs/plans/workflow-language.md, phase 3): every decision of the loop is
// reported (LOOP_DECISIONS, src/tasks/loop.ts) with the code's rule's answer, and kept beside the development
// workflow's as a `loop_shadow` event. When a workflow runs the ticket's loop, its node's answer is what happened and the
// code's rule answers beside it; when the code runs it in shadow, the node of the ticket's development workflow (its
// live version) that stands for the decision answers by the same rule with its own params. Nothing here changes what
// either does. While the code's path still exists, this is what proves the two agree.

import { type Db, event, tx } from "../data/db.ts";
import type { Home } from "../lib/home.ts";
import { local, nowMs } from "../lib/time.ts";
import type { Doc } from "../lib/workflow-doc.ts";
import { walk } from "../lib/workflow-doc.ts";
import { errorsOf, problemText } from "../nodes/check.ts";
import { LOOP_AT, LOOP_DEFAULTS, LOOP_RULES, type LoopAt, type LoopDecision } from "../tasks/loop.ts";
import * as shadowRows from "./data/shadow.ts";
import * as aliases from "./data/wf-aliases.ts";
import * as loops from "./data/wf-loops.ts";
import * as versions from "./data/wf-versions.ts";
import { DEVELOPMENT, DEVELOPMENT_DOC, LOOP_NODE, ticketReadyNode, WORK } from "./nodes/development.ts";
import { checkDoc, isLocked, LIVE, liveVersion } from "./store.ts";

const typeOf = (t: string) => t.replace(/@\d+$/, "");

/** The development workflow as shipped with its params replaced by `from`'s, node type by node type: what a
 *  development workflow from before the loop ran on the graph becomes. */
function carried(from: Doc): Doc {
  const byType = new Map(walk(from.nodes).map((w) => [typeOf(w.node.type), w.node.params]));
  const doc = structuredClone(DEVELOPMENT_DOC);
  for (const w of walk(doc.nodes)) {
    const was = byType.get(typeOf(w.node.type));
    if (was && Object.values(LOOP_NODE).includes(typeOf(w.node.type))) w.node.params = { ...(w.node.params ?? {}), ...was };
  }
  return doc;
}

/** The revision of the development workflow Radar ships: raised with every change to DEVELOPMENT_DOC, so a development
 *  workflow still as Radar shipped it takes the new one. */
export const SHIPPED_REVISION = 3;
const SHIPPED_WHY =
  /^(?:The development loop, shipped with Radar|The loop runs on the graph now|Shipped: the development loop, revision (\d+))/;

/** Which revision of Radar's shipped loop a version is, or null when anyone but Radar's shipping wrote it. */
function shippedRevision(v: { by: string; why: string }): number | null {
  if (v.by !== "radar") return null;
  const m = SHIPPED_WHY.exec(v.why);
  return m ? Number(m[1] ?? 2) : null;
}

/** Saves the development workflow as shipped: once, when there's no workflow of that name yet; and, when its latest
 *  version is an earlier revision of Radar's own (nobody has changed it since), or one from before the loop ran on the
 *  graph (a core/ticket-ready workflow with no core/work), the shipped one with that version's params, live unless the
 *  workflow is locked (then a draft for the person). */
export function shipDevelopment(db: Db, home: Home): boolean {
  const latest = versions.latest(db, DEVELOPMENT);
  const types = latest?.doc ? walk(latest.doc.nodes).map((w) => typeOf(w.node.type)) : [];
  const old = latest?.doc && types.includes(ticketReadyNode.id) && !types.includes(WORK);
  const rev = latest ? shippedRevision(latest) : null;
  if (latest && !old && (rev === null || rev >= SHIPPED_REVISION)) return false;
  const doc = latest?.doc ? carried(latest.doc) : DEVELOPMENT_DOC;
  const bad = errorsOf(checkDoc(db, home, DEVELOPMENT, doc));
  if (bad.length) throw new Error(`the shipped development workflow doesn't check:\n${problemText(bad)}`);
  const version = (latest?.version ?? 0) + 1;
  const live = !latest || !isLocked(db, DEVELOPMENT);
  tx(db, () => {
    const why = `Shipped: the development loop, revision ${SHIPPED_REVISION}${latest ? `, with v${latest.version}'s params` : ""}${live ? "" : " (a draft: the workflow is locked, so the person makes it live)"}`;
    versions.insert(db, { name: DEVELOPMENT, version, doc, by: "radar", at: nowMs(), why, parent: latest?.version ?? null });
    if (live) aliases.set(db, { name: DEVELOPMENT, alias: LIVE, version, by: "radar", at: nowMs() });
    if (latest) event(db, "radar", "flow_changed", null, { name: DEVELOPMENT, version, why, live });
  });
  return true;
}

/** Keeps both answers to one of the loop's decisions: the workflow's that ran it beside the code's rule, or, for a
 *  ticket the code runs in shadow, what its development workflow's live version would have chosen. */
export function shadowDecision(db: Db, d: LoopDecision): void {
  const row = d.ticket ? loops.get(db, d.ticket) : undefined;
  if (d.graph) {
    if (sameAsLast(db, d, d.graph.version, d.graph.chose)) return;
    event(db, "radar", "loop_shadow", d.ticket, {
      at: d.at,
      runner: "graph",
      workflow: d.graph.workflow,
      version: d.graph.version,
      run: d.graph.run,
      node: d.graph.node,
      facts: d.facts,
      ...(d.set && Object.keys(d.set).length ? { set: d.set } : {}),
      chose: d.chose,
      graph: d.graph.chose,
      same: d.graph.chose === d.chose,
    });
    return;
  }
  if (row?.mode === "code") return;
  const name = row?.workflow ?? DEVELOPMENT;
  const live = liveVersion(db, name);
  if (!live) return;
  // A workflow of that name that isn't the loop (no core/ticket-ready) is someone's own: nothing to compare.
  const nodes = walk(live.doc.nodes);
  const typeOf = (t: string) => t.replace(/@\d+$/, "");
  if (!nodes.some((x) => typeOf(x.node.type) === ticketReadyNode.id)) return;
  const node = nodes.find((x) => typeOf(x.node.type) === LOOP_NODE[d.at]);
  // A limit the node doesn't set is the one the code ran with: the default, or the person's setting.
  const params = { ...LOOP_DEFAULTS[d.at], ...(d.set ?? {}), ...(node?.node.params ?? {}) };
  const graph = node ? (LOOP_RULES[d.at] as (f: unknown, p: unknown) => string)(d.facts, params) : null;
  if (sameAsLast(db, d, live.version, graph)) return;
  event(db, "radar", "loop_shadow", d.ticket, {
    at: d.at,
    runner: "code",
    ...(name !== DEVELOPMENT ? { workflow: name } : {}),
    version: live.version,
    node: node?.id ?? null,
    facts: d.facts,
    ...(d.set && Object.keys(d.set).length ? { set: d.set } : {}),
    chose: d.chose,
    graph,
    same: graph === d.chose,
  });
}

/** The code asks again on each read of a PR with nothing new: one decision is one set of facts, kept once. */
function sameAsLast(db: Db, d: LoopDecision, version: number, graph: string | null): boolean {
  const last = shadowRows.lastOf(db, d.ticket, d.at);
  if (!last) return false;
  const p = JSON.parse(last.payload) as { version: number; facts: unknown; chose: string; graph: string | null };
  return p.version === version && p.chose === d.chose && p.graph === graph && JSON.stringify(p.facts) === JSON.stringify(d.facts);
}

export type ShadowAt = { at: LoopAt; decisions: number; differ: number };
export type ShadowDiff = {
  at: LoopAt;
  ticket: string | null;
  when: number;
  version: number;
  chose: string;
  graph: string | null;
  facts: unknown;
};
/** `runner`: who ran the loop at that decision, the graph or the code. */
export type ShadowDecision = ShadowDiff & { node: string | null; same: boolean; runner: "graph" | "code" };
export type ShadowReport = {
  since: number;
  decisions: number;
  differ: number;
  /** Decisions the graph made, the code's rule answering beside it. */
  graph: number;
  by: ShadowAt[];
  differences: ShadowDiff[];
  /** Every decision, oldest first. */
  all: ShadowDecision[];
};

/** The shadow's record since `since`: decisions and differences per decision, and the latest differences. */
export function shadowReport(db: Db, since: number, limit = 20): ShadowReport {
  const by = new Map<LoopAt, ShadowAt>(LOOP_AT.map((at) => [at, { at, decisions: 0, differ: 0 }]));
  const differences: ShadowDiff[] = [];
  const all: ShadowDecision[] = [];
  const lastKey = new Map<string, string>();
  let decisions = 0;
  let differ = 0;
  let graphRan = 0;
  for (const r of shadowRows.since(db, since)) {
    const p = JSON.parse(r.payload) as {
      at: LoopAt;
      version: number;
      node: string | null;
      chose: string;
      graph: string | null;
      same: boolean;
      facts: unknown;
      runner?: "graph" | "code";
    };
    const a = by.get(p.at);
    if (!a) continue;
    // The same decision asked again with nothing new (as each read of a PR once did) counts once.
    const key = JSON.stringify([p.version, p.chose, p.graph, p.facts]);
    if (lastKey.get(`${r.ticket}/${p.at}`) === key) continue;
    lastKey.set(`${r.ticket}/${p.at}`, key);
    all.push({
      at: p.at,
      ticket: r.ticket,
      when: r.at,
      version: p.version,
      node: p.node ?? null,
      chose: p.chose,
      graph: p.graph,
      facts: p.facts,
      same: p.same,
      runner: p.runner ?? "code",
    });
    a.decisions++;
    decisions++;
    if (p.runner === "graph") graphRan++;
    if (p.same) continue;
    a.differ++;
    differ++;
    differences.push({ at: p.at, ticket: r.ticket, when: r.at, version: p.version, chose: p.chose, graph: p.graph, facts: p.facts });
  }
  return { since, decisions, differ, graph: graphRan, by: [...by.values()], differences: differences.slice(-limit).reverse(), all };
}

const WORDS: Record<LoopAt, string> = {
  checks: "Radar's checks: retry or move up",
  gate: "review gate: round or step back",
  "step-back": "PR: another round or step back",
  land: "landing: rebase round or stop",
};

export function shadowText(r: ShadowReport, days: number): string {
  const code = r.decisions - r.graph;
  const who = !r.decisions
    ? ""
    : ` (${[r.graph ? `${r.graph} made by the graph, the code's rule answering beside` : "", code ? `${code} by the code, the development workflow answering beside` : ""].filter(Boolean).join("; ")})`;
  const lines = [
    `The development loop's two answers, the last ${days} days: ${r.decisions} decision${r.decisions === 1 ? "" : "s"}${who}, ${!r.decisions ? "none yet" : r.differ ? `${r.differ} where the two differ` : "the same answer every time"}.`,
    "",
    ...r.by.map(
      (a) => `  ${WORDS[a.at].padEnd(40)} ${String(a.decisions).padStart(5)} decided  ${a.differ ? `${a.differ} differ` : "same"}`,
    ),
  ];
  if (r.differences.length) {
    lines.push("", "Where they differ, newest first:");
    for (const d of r.differences)
      lines.push(
        `  ${local(d.when)}  ${d.ticket ?? "-"}  ${d.at}: the code's rule chose ${d.chose}, development v${d.version} ${d.graph ? `chose ${d.graph}` : "has no node for it"}  ${JSON.stringify(d.facts)}`,
      );
  }
  lines.push(
    "",
    "A decision is counted when the loop asks its rule: Radar's checks on each miss, the review gate when a review blocks (a pass decides nothing), a PR after each round, landing when a rebase is needed. radar flow shadow --json lists each one, with who ran it.",
    "Where the graph runs the loop (radar flow loop), its node's answer is what happened; a difference is a param the workflow changed from the code's limits, on purpose or not. Where the code runs it, change the workflow's params (radar flow edit development) to see what a different limit would have done.",
  );
  return lines.join("\n");
}

export type ShadowNode = { node: string; at: LoopAt; decisions: number; differ: number; graph: Record<string, number> };

/** The shadow's decisions per node of the development workflow: how often each outcome came (an edge taken in shadow),
 *  and how often it differed from the code. Read beside `radar flow numbers development`, which counts real runs. */
export function shadowByNode(r: ShadowReport, version?: number): ShadowNode[] {
  const by = new Map<string, ShadowNode>();
  for (const d of r.all) {
    if (!d.node || (version !== undefined && d.version !== version)) continue;
    const n = by.get(d.node) ?? { node: d.node, at: d.at, decisions: 0, differ: 0, graph: {} };
    n.decisions++;
    if (!d.same) n.differ++;
    if (d.graph) n.graph[d.graph] = (n.graph[d.graph] ?? 0) + 1;
    by.set(d.node, n);
  }
  return [...by.values()];
}

export function shadowNodesText(nodes: ShadowNode[], days: number): string {
  if (!nodes.length) return "";
  return [
    `In shadow, the last ${days} days (the development workflow deciding beside the code, nothing acted on; radar flow shadow):`,
    ...nodes.map(
      (n) =>
        `  ${n.node.padEnd(12)} ${String(n.decisions).padStart(4)} decided  ${Object.entries(n.graph)
          .map(([o, k]) => `${o} ${k}`)
          .join(", ")}${n.differ ? `  (${n.differ} differ from the code)` : ""}`,
    ),
  ].join("\n");
}
