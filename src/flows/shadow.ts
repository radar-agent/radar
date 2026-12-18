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
  const params = { ...LOOP_DEFAULTS[d.at], ...(node?.node.params ?? {}) };
  const graph = node ? (LOOP_RULES[d.at] as (f: unknown, p: unknown) => string)(d.facts, params) : null;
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
export type ShadowReport = { since: number; decisions: number; differ: number; by: ShadowAt[]; differences: ShadowDiff[] };

/** The shadow's record since `since`: decisions and differences per decision, and the latest differences. */
export function shadowReport(db: Db, since: number, limit = 20): ShadowReport {
  const by = new Map<LoopAt, ShadowAt>((Object.keys(LOOP_DEFAULTS) as LoopAt[]).map((at) => [at, { at, decisions: 0, differ: 0 }]));
  const differences: ShadowDiff[] = [];
  let decisions = 0;
  let differ = 0;
  for (const r of shadowRows.since(db, since)) {
    const p = JSON.parse(r.payload) as { at: LoopAt; version: number; chose: string; graph: string | null; same: boolean; facts: unknown };
    const a = by.get(p.at);
    if (!a) continue;
    a.decisions++;
    decisions++;
    if (p.same) continue;
    a.differ++;
    differ++;
    differences.push({ at: p.at, ticket: r.ticket, when: r.at, version: p.version, chose: p.chose, graph: p.graph, facts: p.facts });
  }
  return { since, decisions, differ, by: [...by.values()], differences: differences.slice(-limit).reverse() };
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
    "The code runs the loop; the development workflow only decides beside it. Change its params (radar flow edit development) to see what a different limit would have done.",
  );
  return lines.join("\n");
}
