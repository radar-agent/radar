// The development workflow Radar ships, and the loop's decisions kept: each decision a node of a ticket's development
// run makes (LOOP_DECISIONS, src/tasks/loop.ts) is a `loop_decided` event, with its facts and the limits it decided by,
// so `radar flow dry-run --ticket` can ask a changed version the same question. Older tickets' decisions are
// `loop_shadow` events of the same shape.

import { type Db, event, tx } from "../data/db.ts";
import type { Home } from "../lib/home.ts";
import { nowMs } from "../lib/time.ts";
import type { Doc } from "../lib/workflow-doc.ts";
import { walk } from "../lib/workflow-doc.ts";
import { errorsOf, problemText } from "../nodes/check.ts";
import type { LoopDecision } from "../tasks/loop.ts";
import * as aliases from "./data/wf-aliases.ts";
import * as versions from "./data/wf-versions.ts";
import { DEVELOPMENT, DEVELOPMENT_DOC, LOOP_NODE, ticketReadyNode, WORK } from "./nodes/development.ts";
import { checkDoc, isLocked, LIVE } from "./store.ts";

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
export const SHIPPED_REVISION = 5;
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

/** Keeps one of the loop's decisions as a `loop_decided` event: where it was decided, on what, and what it chose. */
export function recordDecision(db: Db, d: LoopDecision): void {
  event(db, "radar", "loop_decided", d.ticket, {
    at: d.at,
    ...(d.graph ? { workflow: d.graph.workflow, version: d.graph.version, run: d.graph.run, node: d.graph.node } : {}),
    facts: d.facts,
    ...(d.set && Object.keys(d.set).length ? { set: d.set } : {}),
    chose: d.chose,
  });
}
