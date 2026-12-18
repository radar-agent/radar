// The `wf_aliases` table: which version of a workflow each alias names. `live` is the version new runs take.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable } from "../../data/table.ts";

export const AliasRow = Type.Object({
  name: Type.String(),
  alias: Type.String(),
  version: Type.Integer(),
  by: Type.String(),
  at: Type.Integer(),
});
export type AliasRow = Static<typeof AliasRow>;

export const table = defineTable({ name: "wf_aliases", row: AliasRow, key: ["name", "alias"] });

export const get = (db: Db, name: string, alias: string): AliasRow | undefined => table.get(db, { name, alias });
export const set = (db: Db, row: AliasRow) => table.insert(db, row, { or: "replace" });
export const remove = (db: Db, name: string, alias: string) => table.remove(db, { name, alias });
export const of = (db: Db, name: string): AliasRow[] => table.list(db, { name });
