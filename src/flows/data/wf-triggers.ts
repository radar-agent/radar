// The `wf_triggers` table: what each trigger node's type kept between passes (where it read the event log to, when a
// schedule last fell due), so an event starts at most one run and a schedule never fires for the time before.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../../data/db.ts";
import { defineTable } from "../../data/table.ts";
import * as events from "../../data/tables/events.ts";

export const TriggerStateRow = Type.Object({
  workflow: Type.String(),
  node: Type.String(),
  state: Type.Record(Type.String(), Type.Unknown()),
});
export type TriggerStateRow = Static<typeof TriggerStateRow>;

export const table = defineTable({ name: "wf_triggers", row: TriggerStateRow, key: ["workflow", "node"], json: ["state"] });

export const get = (db: Db, workflow: string, node: string): TriggerStateRow | undefined => table.get(db, { workflow, node });
export const put = (db: Db, row: TriggerStateRow) => table.insert(db, row, { or: "replace" });

/** The newest event's seq: where a new event trigger starts reading. */
export const lastSeq = (db: Db): number => (stmt(db, "SELECT COALESCE(MAX(seq), 0) AS s FROM events").get() as { s: number }).s;

/** The last event's seq before `time`: where reading the log from that time starts. */
export const seqBefore = (db: Db, time: number): number =>
  (stmt(db, "SELECT COALESCE(MAX(seq), 0) AS s FROM events WHERE at < ?").get(time) as { s: number }).s;

/** Events of `kind` after `seq`, oldest first, at most `limit`. */
export function eventsAfter(db: Db, kind: string, seq: number, limit = 200): events.EventRow[] {
  return (
    stmt(db, "SELECT * FROM events WHERE kind = ? AND seq > ? ORDER BY seq LIMIT ?").all(kind, seq, limit) as Record<string, never>[]
  ).map((r) => events.table.decode(r) as events.EventRow);
}

/** Whether a trigger was held at its daily most since `since` (so the lead hears it once a day). */
export const limitedSince = (db: Db, workflow: string, node: string, since: number): boolean =>
  stmt(
    db,
    "SELECT 1 FROM events WHERE kind = 'flow_trigger_limited' AND at >= ? AND json_extract(payload, '$.flow') = ? AND json_extract(payload, '$.trigger') = ? LIMIT 1",
  ).get(since, workflow, node) !== undefined;
