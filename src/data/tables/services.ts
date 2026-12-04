// The `services` table. The services Radar connects to, whether each works, and its schedule (src/services/).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.
// `settings` (JSON: the service's schedule and options) stays text: src/services/service.ts reads an empty one as {},
// and its rows are handed on whole (checkService), so it parses where it reads.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const ServiceRow = Type.Object({
  id: Type.String(),
  status: Type.String(),
  account: Nullable(Type.String()),
  last_ok_at: Nullable(Type.Integer()),
  last_error: Nullable(Type.String()),
  last_polled_at: Nullable(Type.Integer()),
  updated_at: Type.Integer(),
  /** JSON: {days, from, to, everyMins, options}. */
  settings: Type.String(),
});
export type ServiceRow = Static<typeof ServiceRow>;
export type ServiceInsert = InsertOf<ServiceRow, "id" | "status" | "updated_at">;
export type ServicePatch = Partial<Omit<ServiceRow, "id">>;

export const table = defineTable({ name: "services", row: ServiceRow, key: ["id"] });

export const get = (db: Db, id: string): ServiceRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: ServiceInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, id: string, p: ServicePatch): number => table.patch(db, { id }, p);
export const remove = (db: Db, id: string): number => table.remove(db, { id });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** Writes a service's whole row: made, or replaced in place. */
export function upsert(db: Db, r: ServiceRow): void {
  stmt(
    db,
    `INSERT INTO services (id, status, account, last_ok_at, last_error, last_polled_at, settings, updated_at) VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET status = excluded.status, account = excluded.account, last_ok_at = excluded.last_ok_at,
       last_error = excluded.last_error, last_polled_at = excluded.last_polled_at, settings = excluded.settings, updated_at = excluded.updated_at`,
  ).run(r.id, r.status, r.account, r.last_ok_at, r.last_error, r.last_polled_at, r.settings, r.updated_at);
}
