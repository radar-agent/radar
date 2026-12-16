// The `ingest_claims` table (src/ingest/data/migrations/): the source each reading pass holds (src/ingest/claims.ts).

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable } from "../../data/table.ts";

export const ClaimRow = Type.Object({
  source: Type.String(),
  holder: Type.String(),
  pid: Type.Integer(),
  at: Type.Integer(),
  until: Type.Integer(),
});
export type ClaimRow = Static<typeof ClaimRow>;

export const table = defineTable({ name: "ingest_claims", row: ClaimRow, key: ["source"] });

export const get = (db: Db, source: string): ClaimRow | undefined => table.get(db, { source });
export const list = table.list;
export const put = (db: Db, row: ClaimRow) => table.insert(db, row, { or: "replace" });
export const removeWhere = table.removeWhere;
