// The `flow_triggers` table (src/flows/data/schema.ts): where each flow's triggers have read to, so a schedule never
// fires for the time before Radar first read it and an event starts at most one run.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../../data/db.ts";
import { defineTable, Nullable } from "../../data/table.ts";
import * as events from "../../data/tables/events.ts";

export const TriggerRow = Type.Object({
  flow: Type.String(),
  trigger: Type.Integer(),
  first_seen: Type.Integer(),
  last_seq: Type.Integer(),
  last_due: Nullable(Type.Integer()),
});
export type TriggerRow = Static<typeof TriggerRow>;

export const table = defineTable({ name: "flow_triggers", row: TriggerRow, key: ["flow", "trigger"] });

export const get = (db: Db, flow: string, trigger: number): TriggerRow | undefined => table.get(db, { flow, trigger });
export const insert = (db: Db, row: TriggerRow) => table.insert(db, row, { or: "replace" });
export const patch = (db: Db, flow: string, trigger: number, p: Partial<Omit<TriggerRow, "flow" | "trigger">>) =>
  table.patch(db, { flow, trigger }, p);

/** The newest event's seq: where a new event trigger starts reading. */
export const lastSeq = (db: Db): number => (stmt(db, "SELECT COALESCE(MAX(seq), 0) AS s FROM events").get() as { s: number }).s;

/** Events of `kind` after `seq`, oldest first, at most `limit`. */
export function eventsAfter(db: Db, kind: string, seq: number, limit = 200): events.EventRow[] {
  return (
    stmt(db, "SELECT * FROM events WHERE kind = ? AND seq > ? ORDER BY seq LIMIT ?").all(kind, seq, limit) as Record<string, never>[]
  ).map((r) => events.table.decode(r) as events.EventRow);
}

/** Whether a trigger was held at its daily most since `since` (so the lead hears it once a day). */
export const limitedSince = (db: Db, key: string, since: number): boolean =>
  stmt(db, "SELECT 1 FROM events WHERE kind = 'flow_trigger_limited' AND at >= ? AND json_extract(payload, '$.trigger') = ? LIMIT 1").get(
    since,
    key,
  ) !== undefined;
