// The `fit_reference` table (src/fit/data/migrations/): the reference set, finished tickets frozen with their profile,
// brief, accepted change and outcome, that the difficulty scale is held to.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../../data/db.ts";
import { defineTable, Nullable } from "../../data/table.ts";

export const ReferenceRow = Type.Object({
  ticket: Type.String(),
  frozen_at: Type.Integer(),
  kind: Type.String(),
  facets: Type.Record(Type.String(), Type.Integer()),
  difficulty: Type.Integer(),
  scorer: Type.String(),
  size: Nullable(Type.Integer()),
  title: Type.String(),
  brief: Type.String(),
  diff: Nullable(Type.String()),
  grade: Type.Number(),
  pass: Type.Integer(),
  label: Type.String(),
});
export type ReferenceRow = Static<typeof ReferenceRow>;

export const table = defineTable({ name: "fit_reference", row: ReferenceRow, key: ["ticket"], json: ["facets"], prose: ["brief"] });

export const all = (db: Db): ReferenceRow[] => table.list(db, {}, { order: [["ticket", "asc"]] });
export const count = (db: Db): number => table.count(db, {});
export const insert = (db: Db, row: ReferenceRow) => table.insert(db, row);
/** Empties the set, for a new one to be frozen. */
export const clear = (db: Db): number => Number(stmt(db, "DELETE FROM fit_reference").run().changes);
