// The development loop in shadow (docs/plans/workflow-language.md, phase 3): Radar's code runs the loop and reports
// each decision it makes (LOOP_DECISIONS, src/tasks/loop.ts); here the node of the live `development` workflow that
// stands for that decision decides too, by the same rule with its own params, and both answers are kept as a
// `loop_shadow` event. Nothing here changes what the code does. A workflow that agrees with the code on real work is
// what moving the loop onto the graph waits for.

import { type Db, event, tx } from "../data/db.ts";
import type { Home } from "../lib/home.ts";
import { local, nowMs } from "../lib/time.ts";
import { walk } from "../lib/workflow-doc.ts";
import { errorsOf, problemText } from "../nodes/check.ts";
import { LOOP_DEFAULTS, LOOP_RULES, type LoopAt, type LoopDecision } from "../tasks/loop.ts";
import * as shadowRows from "./data/shadow.ts";
import * as aliases from "./data/wf-aliases.ts";
import * as versions from "./data/wf-versions.ts";
import { DEVELOPMENT, DEVELOPMENT_DOC, LOOP_NODE, ticketReadyNode } from "./nodes/development.ts";
import { checkDoc, LIVE, liveVersion } from "./store.ts";

/** Saves the development workflow as shipped, once: when there's no workflow of that name yet. */
export function shipDevelopment(db: Db, home: Home): boolean {
  if (versions.latest(db, DEVELOPMENT)) return false;
  const bad = errorsOf(checkDoc(db, home, DEVELOPMENT, DEVELOPMENT_DOC));
  if (bad.length) throw new Error(`the shipped development workflow doesn't check:\n${problemText(bad)}`);
  tx(db, () => {
    const why = "The development loop as Radar's code runs it, shipped with Radar: it runs in shadow beside the code";
    versions.insert(db, { name: DEVELOPMENT, version: 1, doc: DEVELOPMENT_DOC, by: "radar", at: nowMs(), why, parent: null });
    aliases.set(db, { name: DEVELOPMENT, alias: LIVE, version: 1, by: "radar", at: nowMs() });
  });
  return true;
}

/** What the live development workflow decides beside one of the code's decisions, kept with it. */
export function shadowDecision(db: Db, d: LoopDecision): void {
  const live = liveVersion(db, DEVELOPMENT);
  if (!live) return;
  // A workflow of that name that isn't the loop (no core/ticket-ready) is someone's own: nothing to compare.
  const nodes = walk(live.doc.nodes);
  const typeOf = (t: string) => t.replace(/@\d+$/, "");
  if (!nodes.some((x) => typeOf(x.node.type) === ticketReadyNode.id)) return;
  const node = nodes.find((x) => typeOf(x.node.type) === LOOP_NODE[d.at]);
  // A limit the node doesn't set is the one the code ran with: the default, or the person's setting.
  const params = { ...LOOP_DEFAULTS[d.at], ...(d.set ?? {}), ...(node?.node.params ?? {}) };
  const graph = node ? (LOOP_RULES[d.at] as (f: unknown, p: unknown) => string)(d.facts, params) : null;
  // The code asks again on each read of a PR with nothing new: one decision is one set of facts, kept once.
  const last = shadowRows.lastOf(db, d.ticket, d.at);
  if (last) {
    const p = JSON.parse(last.payload) as { version: number; facts: unknown; chose: string; graph: string | null };
    if (p.version === live.version && p.chose === d.chose && p.graph === graph && JSON.stringify(p.facts) === JSON.stringify(d.facts))
      return;
  }
  event(db, "radar", "loop_shadow", d.ticket, {
    at: d.at,
    version: live.version,
    node: node?.id ?? null,
    facts: d.facts,
    chose: d.chose,
    graph,
    same: graph === d.chose,
  });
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
export type ShadowDecision = ShadowDiff & { node: string | null; same: boolean };
export type ShadowReport = {
  since: number;
  decisions: number;
  differ: number;
  by: ShadowAt[];
  differences: ShadowDiff[];
  /** Every decision, oldest first. */
  all: ShadowDecision[];
};

/** The shadow's record since `since`: decisions and differences per decision, and the latest differences. */
export function shadowReport(db: Db, since: number, limit = 20): ShadowReport {
  const by = new Map<LoopAt, ShadowAt>((Object.keys(LOOP_DEFAULTS) as LoopAt[]).map((at) => [at, { at, decisions: 0, differ: 0 }]));
  const differences: ShadowDiff[] = [];
  const all: ShadowDecision[] = [];
  const lastKey = new Map<string, string>();
  let decisions = 0;
  let differ = 0;
  for (const r of shadowRows.since(db, since)) {
    const p = JSON.parse(r.payload) as {
      at: LoopAt;
      version: number;
      node: string | null;
      chose: string;
      graph: string | null;
      same: boolean;
      facts: unknown;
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
    });
    a.decisions++;
    decisions++;
    if (p.same) continue;
    a.differ++;
    differ++;
    differences.push({ at: p.at, ticket: r.ticket, when: r.at, version: p.version, chose: p.chose, graph: p.graph, facts: p.facts });
  }
  return { since, decisions, differ, by: [...by.values()], differences: differences.slice(-limit).reverse(), all };
}

const WORDS: Record<LoopAt, string> = {
  checks: "Radar's checks: retry or move up",
  gate: "review gate: round or step back",
  "step-back": "PR: another round or step back",
  land: "landing: rebase round or stop",
};

export function shadowText(r: ShadowReport, days: number): string {
  const lines = [
    `The development loop in shadow, the last ${days} days: ${r.decisions} decision${r.decisions === 1 ? "" : "s"}, ${!r.decisions ? "none yet" : r.differ ? `${r.differ} where the development workflow would have chosen differently` : "the development workflow agreed with every one"}.`,
    "",
    ...r.by.map(
      (a) => `  ${WORDS[a.at].padEnd(40)} ${String(a.decisions).padStart(5)} decided  ${a.differ ? `${a.differ} differ` : "same"}`,
    ),
  ];
  if (r.differences.length) {
    lines.push("", "Where it differed, newest first:");
    for (const d of r.differences)
      lines.push(
        `  ${local(d.when)}  ${d.ticket ?? "-"}  ${d.at}: the code chose ${d.chose}, development v${d.version} ${d.graph ? `would choose ${d.graph}` : "has no node for it"}  ${JSON.stringify(d.facts)}`,
      );
  }
  lines.push(
    "",
    "A decision is counted when the code asks its rule: Radar's checks on each miss, the review gate when a review blocks (a pass decides nothing), a PR after each round, landing when a rebase is needed. radar flow shadow --json lists each one.",
    "The code runs the loop; the development workflow only decides beside it. Change its params (radar flow edit development) to see what a different limit would have done.",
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
