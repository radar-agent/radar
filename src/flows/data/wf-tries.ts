// The `wf_tries` table (src/flows/data/migrations/20261220-tries.ts): each weighted try of a candidate version, open
// while ended_at is null.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../../data/db.ts";
import { defineTable, type InsertOf, Nullable } from "../../data/table.ts";

export const TryEnd = Type.Union([Type.Literal("promoted"), Type.Literal("stopped"), Type.Literal("guardrail"), Type.Literal("replaced")]);
export type TryEnd = Static<typeof TryEnd>;

export const TryRow = Type.Object({
  id: Type.Integer(),
  name: Type.String(),
  version: Type.Integer(),
  against: Type.Integer(),
  share: Type.Integer({ minimum: 1, maximum: 50 }),
  why: Type.String(),
  by: Type.String(),
  started_at: Type.Integer(),
  ended_at: Nullable(Type.Integer()),
  ended: Nullable(TryEnd),
  ended_why: Nullable(Type.String()),
});
export type TryRow = Static<typeof TryRow>;
export const table = defineTable({ name: "wf_tries", row: TryRow, key: ["id"], prose: ["why", "ended_why"] });

export const insert = (db: Db, row: InsertOf<TryRow, "name" | "version" | "against" | "share" | "why" | "by" | "started_at">): number =>
  Number(table.insert(db, row).lastInsertRowid);
/** The try a workflow has open, if any. */
export const open = (db: Db, name: string): TryRow | undefined => table.find(db, { name, ended_at: null });
export const end = (db: Db, id: number, p: { ended_at: number; ended: TryEnd; ended_why: string }) => table.patch(db, { id }, p);
/** Every try of a workflow, newest first. */
export const of = (db: Db, name: string): TryRow[] => table.list(db, { name }, { order: [["id", "desc"]] });
/** Every open try, of every workflow. */
export const allOpen = (db: Db): TryRow[] => table.list(db, { ended_at: null });
/** Whether the lead was told a try's candidate broke a guardrail (`flow_try_guardrail`): it hears it once. */
export const guardrailTold = (db: Db, id: number): boolean =>
  stmt(db, "SELECT 1 FROM events WHERE kind = 'flow_try_guardrail' AND json_extract(payload, '$.try') = ? LIMIT 1").get(id) !== undefined;
