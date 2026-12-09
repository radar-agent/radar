// The `improve_controls` table (src/evals/data/schema.ts): the improvement level and pin per role, '*' for the rest.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { stmt } from "../../data/db.ts";
import { defineTable, Nullable } from "../../data/table.ts";

export const ImproveControlRow = Type.Object({
  role: Type.String(),
  level: Nullable(Type.Integer()),
  pinned: Type.Integer(),
  set_by: Type.String(),
  set_at: Type.Integer(),
});
export type ImproveControlRow = Static<typeof ImproveControlRow>;

export const table = defineTable({ name: "improve_controls", row: ImproveControlRow, key: ["role"] });

export const get = (db: Db, role: string): ImproveControlRow | undefined => table.get(db, { role });
export const list = table.list;

/** Sets a role's level or pin (whichever is given), keeping the other. */
export const upsert = (db: Db, r: { role: string; level?: number | null; pinned?: boolean; by: string; at: number }) => {
  const was = get(db, r.role);
  const level = r.level !== undefined ? r.level : (was?.level ?? null);
  const pinned = r.pinned !== undefined ? (r.pinned ? 1 : 0) : (was?.pinned ?? 0);
  stmt(
    db,
    `INSERT INTO improve_controls (role, level, pinned, set_by, set_at) VALUES (?,?,?,?,?)
     ON CONFLICT(role) DO UPDATE SET level = excluded.level, pinned = excluded.pinned, set_by = excluded.set_by, set_at = excluded.set_at`,
  ).run(r.role, level, pinned, r.by, r.at);
};
