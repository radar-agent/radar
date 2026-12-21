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
import { diffDocs } from "../nodes/ops.ts";
import type { LoopDecision } from "../tasks/loop.ts";
import * as aliases from "./data/wf-aliases.ts";
import * as versions from "./data/wf-versions.ts";
import { DEVELOPMENT, DEVELOPMENT_DOC, LOOP_NODE, ticketReadyNode, WORK } from "./nodes/development.ts";
import { checkDoc, isLocked, LIVE, liveVersion } from "./store.ts";

const typeOf = (t: string) => t.replace(/@\d+$/, "");

/** The development workflow as shipped, with `from`'s params on each of the loop's nodes: by the node's id when `from`
 *  has a node of that id and type, else from `from`'s node of that type. */
function carried(from: Doc): Doc {
  const byId = new Map(walk(from.nodes).map((w) => [w.id, w.node]));
  const byType = new Map(walk(from.nodes).map((w) => [typeOf(w.node.type), w.node.params]));
  const doc = structuredClone(DEVELOPMENT_DOC);
  for (const w of walk(doc.nodes)) {
    const type = typeOf(w.node.type);
    if (!Object.values(LOOP_NODE).includes(type)) continue;
    const same = byId.get(w.id);
    const was = same && typeOf(same.type) === type ? same.params : byType.get(type);
    if (was) w.node.params = { ...(w.node.params ?? {}), ...was };
  }
  return doc;
}

/** The revision of the development workflow Radar ships: raised with every change to DEVELOPMENT_DOC, so a development
 *  workflow still as Radar shipped it takes the new one, and one someone changed is offered it as a draft. */
export const SHIPPED_REVISION = 5;
const SHIPPED_WHY =
  /^(?:The development loop, shipped with Radar|The loop runs on the graph now|Shipped: the development loop, revision (\d+))/;

/** Which revision of Radar's shipped loop a version is, or null when anyone but Radar's shipping wrote it. */
function shippedRevision(v: { by: string; why: string }): number | null {
  if (v.by !== "radar") return null;
  const m = SHIPPED_WHY.exec(v.why);
  return m ? Number(m[1] ?? 2) : null;
}

/** Saves the development workflow as shipped, judged by the live version (else the newest):
 *  - when there's none yet, or the live one is an earlier revision of Radar's own or from before the loop ran on the
 *    graph (a core/ticket-ready workflow with no core/work): the shipped one with its params, live unless the workflow
 *    is locked (then a draft for the person);
 *  - when the live one is someone's own: the shipped one with its params as a draft, once per revision, and the lead
 *    hears what it would change (`flow_revision_offered`). The live version stays live.
 *  True when it saved one. */
export function shipDevelopment(db: Db, home: Home): boolean {
  const latest = versions.latest(db, DEVELOPMENT);
  // Removed (a last version with no document): it stays removed.
  if (latest && !latest.doc) return false;
  const base = liveVersion(db, DEVELOPMENT) ?? (latest?.doc ? liveVersion(db, DEVELOPMENT, latest.version) : null);
  const types = base?.doc ? walk(base.doc.nodes).map((w) => typeOf(w.node.type)) : [];
  const old = base?.doc && types.includes(ticketReadyNode.id) && !types.includes(WORK);
  const rev = base ? shippedRevision(base) : null;
  if (base && !old && rev !== null && rev >= SHIPPED_REVISION) return false;
  const own = Boolean(base && !old && rev === null);
  if (own && versions.of(db, DEVELOPMENT).some((v) => (shippedRevision(v) ?? 0) >= SHIPPED_REVISION)) return false;
  const doc = base?.doc ? carried(base.doc) : DEVELOPMENT_DOC;
  const bad = errorsOf(checkDoc(db, home, DEVELOPMENT, doc));
  if (bad.length) throw new Error(`the shipped development workflow doesn't check:\n${problemText(bad)}`);
  const version = (latest?.version ?? 0) + 1;
  const live = !latest || (!own && !isLocked(db, DEVELOPMENT));
  const changes = base ? diffDocs(base.doc, doc) : [];
  tx(db, () => {
    const why = `Shipped: the development loop, revision ${SHIPPED_REVISION}${base ? `, with v${base.version}'s params` : ""}${live ? "" : own ? ` (a draft: v${base?.version} is someone's own, so it stays live until this is promoted)` : " (a draft: the workflow is locked, so the person makes it live)"}`;
    versions.insert(db, {
      name: DEVELOPMENT,
      version,
      doc,
      by: "radar",
      at: nowMs(),
      why,
      parent: base?.version ?? latest?.version ?? null,
    });
    if (live) aliases.set(db, { name: DEVELOPMENT, alias: LIVE, version, by: "radar", at: nowMs() });
    if (latest) event(db, "radar", "flow_changed", null, { name: DEVELOPMENT, version, why, live, changes });
    if (own)
      event(db, "radar", "flow_revision_offered", null, {
        name: DEVELOPMENT,
        version,
        revision: SHIPPED_REVISION,
        live: base?.version ?? null,
        changes,
      });
  });
  return true;
}

/** The newest draft Radar's shipping saved beside a live version that isn't Radar's: what `radar doctor` names. */
export function offeredRevision(db: Db): { version: number; live: number; revision: number } | null {
  const live = liveVersion(db, DEVELOPMENT);
  if (!live || shippedRevision(live) !== null) return null;
  const draft = versions.of(db, DEVELOPMENT).find((v) => v.version > live.version && shippedRevision(v) !== null);
  const revision = draft ? shippedRevision(draft) : null;
  return draft && revision !== null ? { version: draft.version, live: live.version, revision } : null;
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
