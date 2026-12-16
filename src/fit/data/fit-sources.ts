// The `fit_sources` table (src/fit/data/migrations/): when each public source of priors or model facts was last read,
// and whether that worked.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable, Nullable } from "../../data/table.ts";

export const SourceRow = Type.Object({
  id: Type.String(),
  what: Type.Union([Type.Literal("priors"), Type.Literal("facts")]),
  tried_at: Type.Integer(),
  fetched_at: Nullable(Type.Integer()),
  rows: Type.Integer(),
  error: Nullable(Type.String()),
});
export type SourceRow = Static<typeof SourceRow>;

export const table = defineTable({ name: "fit_sources", row: SourceRow, key: ["id"] });

export const all = (db: Db): SourceRow[] => table.list(db, {}, { order: [["id", "asc"]] });
export const get = (db: Db, id: string): SourceRow | undefined => table.get(db, { id });
export const put = (db: Db, row: SourceRow) => table.insert(db, row, { or: "replace" });
