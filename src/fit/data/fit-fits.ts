// The `fit_fits` table (src/fit/data/migrations/): every fit of abilities, newest last; each one's findings are in
// `fit_abilities`.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../../data/db.ts";
import { defineTable, type InsertOf, Nullable } from "../../data/table.ts";

export const FitRow = Type.Object({
  id: Type.Integer(),
  at: Type.Integer(),
  label: Type.String(),
  outcomes: Type.Integer(),
  shift: Nullable(Type.Number()),
  ms: Type.Integer(),
});
export type FitRow = Static<typeof FitRow>;

export const table = defineTable({ name: "fit_fits", row: FitRow, key: ["id"] });

export const insert = (db: Db, row: InsertOf<FitRow, "at" | "label" | "outcomes" | "ms">): number =>
  Number(table.insert(db, row).lastInsertRowid);
/** The newest fit, and the one before it. */
export const latest = (db: Db, n = 1): FitRow[] => table.list(db, {}, { order: [["id", "desc"]], limit: n });
/** Removes fits made before `before`, and their findings, keeping the newest `keep` whatever their age. */
export function prune(db: Db, before: number, keep: number): number {
  const old = (
    stmt(db, "SELECT id FROM fit_fits WHERE at < ? AND id NOT IN (SELECT id FROM fit_fits ORDER BY id DESC LIMIT ?)").all(before, keep) as {
      id: number;
    }[]
  ).map((r) => r.id);
  for (const id of old) {
    stmt(db, "DELETE FROM fit_abilities WHERE fit = ?").run(id);
    stmt(db, "DELETE FROM fit_fits WHERE id = ?").run(id);
  }
  return old.length;
}
