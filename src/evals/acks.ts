// Acknowledging a broken invariant (`radar eval ack`, the Acknowledge button on Home's Broken section): the person has
// seen it, so Home stops listing it. Each acknowledgement is an `invariant_acknowledged` event, `{ invariant, through }`,
// `through` the time of the latest break it covers. A break after that shows again, so acknowledging never hides a new
// problem. Only Home, a "needs attention" view, reads them: the event log, the Activity page and `radar eval invariants`
// keep every break, and the lead hears each one as it's found (src/lead/wake.ts), before anyone could acknowledge it.
import { type Db, event, tx } from "../data/db.ts";
import { acknowledgedThrough, latestBreaks } from "../data/queries/invariants.ts";

export class AckError extends Error {
  override name = "AckError";
}

/** The person themselves: in a terminal (`human:<you>`) or the web UI (`human:<you> via ui`). Not an agent, and not the
 *  lead's attended session (`human:<you> via lead`): an agent never acknowledges a broken rule, its own or another's,
 *  since that takes it off the person's view. */
export const isPerson = (actor: string) => actor.startsWith("human:") && (!actor.includes(" via ") || actor.endsWith(" via ui"));

export const PERSON_ONLY = "acknowledging a broken invariant is the person's: an agent never takes one off their view";

/** How far each invariant's breaks are acknowledged (epoch ms), by name. */
export const acksThrough = (db: Db): Map<string, number> => new Map(acknowledgedThrough(db).map((r) => [r.invariant, Number(r.through)]));

export type Ack = { invariant: string; through: number };

/** Acknowledges invariants' breaks as `actor` (the person only), and returns what it acknowledged: each named one
 *  through its latest break (or through `through`, the break the person saw, if that's earlier, so one that came in
 *  since still shows), or with `all` every invariant with a break not yet acknowledged. One already acknowledged that
 *  far is left out. */
export function acknowledgeInvariants(db: Db, actor: string, which: "all" | { invariant: string; through?: number }[]): Ack[] {
  if (!isPerson(actor)) throw new AckError(`${PERSON_ONLY} (ask them: radar eval ack, or Acknowledge on Home)`);
  const latest = new Map(latestBreaks(db).map((r) => [r.invariant, r.at]));
  const acked = acksThrough(db);
  const wanted = which === "all" ? [...latest.keys()].sort().map((invariant) => ({ invariant, through: undefined })) : which;
  const out: Ack[] = [];
  for (const w of wanted) {
    const last = latest.get(w.invariant);
    if (last === undefined) throw new AckError(`no break of ${w.invariant} is recorded (radar eval invariants lists the rules)`);
    if (w.through !== undefined && !Number.isFinite(w.through)) throw new AckError("through is a time in epoch milliseconds");
    const through = Math.min(last, w.through ?? last);
    if (through <= (acked.get(w.invariant) ?? -1)) continue;
    out.push({ invariant: w.invariant, through });
    acked.set(w.invariant, through);
  }
  tx(db, () => {
    for (const a of out) event(db, actor, "invariant_acknowledged", null, a);
  });
  return out;
}
