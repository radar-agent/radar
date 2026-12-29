// What starts runs by itself, read each conductor pass: every live workflow's trigger nodes whose type fires (a schedule,
// an event). Each type says which runs are due and what to keep for next time (wf_triggers); this holds every trigger
// to its most runs a day (`max`, 10 by default: past it the trigger waits and the lead hears it once a day) and a
// `single` one to one run at a time. A trigger's runs are started as whoever saved the live version: the lead's under
// the same autonomy as its own.

import { type Actor, event } from "../data/db.ts";
import { nowMs } from "../lib/time.ts";
import { DocError } from "../lib/workflow-doc.ts";
import { nodeType } from "../nodes/types.ts";
import * as runs from "./data/wf-runs.ts";
import * as state from "./data/wf-triggers.ts";
import { type Ctx, startRun } from "./run.ts";
import { FlowError, listWorkflows } from "./store.ts";

const DAY = 86_400_000;
export const TRIGGER_MAX = 10;

/** Starts every run that's due; returns their ids. */
export function fireTriggers(c: Ctx): string[] {
  const started: string[] = [];
  const now = nowMs();
  for (const w of listWorkflows(c.db)) {
    if (!w.live) continue;
    for (const [id, n] of Object.entries(w.live.doc.nodes)) {
      const t = nodeType(n.type);
      if (!t?.trigger?.fire) continue;
      const params = n.params ?? {};
      const was = state.get(c.db, w.name, id)?.state ?? {};
      let fired: ReturnType<NonNullable<typeof t.trigger.fire>>;
      try {
        fired = t.trigger.fire({ db: c.db, workflow: w.name, node: id, params, state: was, now });
      } catch (e) {
        event(c.db, "conductor", "flow_trigger_skipped", null, { flow: w.name, trigger: id, why: (e as Error).message });
        continue;
      }
      state.put(c.db, { workflow: w.name, node: id, state: fired.state });
      const max = Number(params.max ?? TRIGGER_MAX);
      for (const r of fired.runs) {
        if (runs.startedBy(c.db, w.name, id, now - DAY) >= max) {
          if (!state.limitedSince(c.db, w.name, id, now - DAY))
            event(c.db, "conductor", "flow_trigger_limited", null, { flow: w.name, trigger: id, max });
          break;
        }
        if (t.trigger.single && runs.triggerRunning(c.db, w.name, id)) {
          event(c.db, "conductor", "flow_trigger_skipped", null, { flow: w.name, trigger: id, why: "its last run is still going" });
          continue;
        }
        try {
          started.push(
            startRun(c, w.live.by as Actor, w.name, { title: r.title, trigger: { node: id, outputs: r.outputs, about: r.about } }).id,
          );
        } catch (e) {
          if (!(e instanceof FlowError || e instanceof DocError)) throw e;
          event(c.db, "conductor", "flow_trigger_skipped", null, { flow: w.name, trigger: id, why: e.message });
        }
      }
    }
  }
  return started;
}

/** Each trigger of a workflow's live version: its type, how many runs it started today, its most. */
export function triggersOf(
  c: Ctx,
  name: string,
): { node: string; type: string; today: number; max: number; state: Record<string, unknown> }[] {
  const w = listWorkflows(c.db).find((x) => x.name === name)?.live;
  if (!w) return [];
  const now = nowMs();
  return Object.entries(w.doc.nodes).flatMap(([id, n]) => {
    const t = nodeType(n.type);
    if (!t?.trigger?.fire) return [];
    return [
      {
        node: id,
        type: n.type,
        today: runs.startedBy(c.db, name, id, now - DAY),
        max: Number(n.params?.max ?? TRIGGER_MAX),
        state: state.get(c.db, name, id)?.state ?? {},
      },
    ];
  });
}
