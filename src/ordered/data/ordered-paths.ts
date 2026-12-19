// The `ordered_paths` table (src/ordered/data/migrations/): each repo's folders whose entries must sort in the order
// they land.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable } from "../../data/table.ts";

export const OrderedPathsRow = Type.Object({
  repo: Type.String(),
  paths: Type.Array(Type.String()),
  by: Type.String(),
  at: Type.Integer(),
});
export type OrderedPathsRow = Static<typeof OrderedPathsRow>;

export const table = defineTable({ name: "ordered_paths", row: OrderedPathsRow, key: ["repo"], json: ["paths"] });

export const get = (db: Db, repo: string): OrderedPathsRow | undefined => table.get(db, { repo });
export const put = (db: Db, row: OrderedPathsRow) => table.insert(db, row, { or: "replace" });
export const remove = (db: Db, repo: string) => table.remove(db, { repo }) > 0;
