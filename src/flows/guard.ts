// Guardrails held after a change (docs/plans/workflow-language.md, "Versions and experiments"): a live version that,
// over at least MIN_RUNS finished runs, misses a guardrail its parent kept over its own runs is put back to its parent
// by Radar, and the lead hears it. A version the person made, or a workflow they locked, stays: the lead hears what
// broke, to tell them. Each version is judged once. Read hourly by the conductor's flows job.

import { type Db, event, tx } from "../data/db.ts";
import { isPerson } from "../lib/actor.ts";
import type { Home } from "../lib/home.ts";
import { nowMs } from "../lib/time.ts";
import * as aliases from "./data/wf-aliases.ts";
import { judged } from "./data/wf-runs.ts";
import { numbersOf } from "./numbers.ts";
import { isLocked, LIVE, listWorkflows } from "./store.ts";

/** The fewest finished runs of a version its guardrails are judged on. */
export const MIN_RUNS = 5;

export type Broken = { workflow: string; version: number; to: number | null; guardrails: string[] };

/** Every live version whose guardrails broke since its parent's; rolls back what it may. */
export function guardLive(c: { db: Db; home: Home }): Broken[] {
  const out: Broken[] = [];
  for (const w of listWorkflows(c.db)) {
    const live = w.live;
    if (!live || live.parent === null || !live.doc.goal?.guardrails?.length) continue;
    if (judged(c.db, w.name, live.version)) continue;
    const now = numbersOf(c.db, w.name, live.doc, { version: live.version, days: 90 });
    if (now.runs - now.running < MIN_RUNS) continue;
    const before = numbersOf(c.db, w.name, live.doc, { version: live.parent, days: 90 });
    const broke = now.guardrails.filter((g) => g.ok === false && before.guardrails.find((b) => b.name === g.name)?.ok === true);
    if (!broke.length) continue;
    const said = broke.map(
      (g) =>
        `${g.name} ${g.share ? `${Math.round((g.value ?? 0) * 100)}%` : g.value} (limit ${g.share ? `${Math.round((g.limit ?? g.target ?? 0) * 100)}%` : (g.limit ?? g.target)})`,
    );
    const mayRoll = !isPerson(live.by) && !isLocked(c.db, w.name);
    tx(c.db, () => {
      if (mayRoll) aliases.set(c.db, { name: w.name, alias: LIVE, version: live.parent as number, by: "radar", at: nowMs() });
      event(c.db, "radar", "flow_guardrail_broken", null, {
        flow: w.name,
        version: live.version,
        parent: live.parent,
        runs: now.runs - now.running,
        guardrails: said,
        rolled_back: mayRoll,
      });
    });
    out.push({ workflow: w.name, version: live.version, to: mayRoll ? live.parent : null, guardrails: said });
  }
  return out;
}
