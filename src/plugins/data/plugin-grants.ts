// The `plugin_grants` table (src/plugins/data/schema.ts): the access the person approved for each plugin.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable } from "../../data/table.ts";

export const GrantRow = Type.Object({
  plugin: Type.String(),
  scopes: Type.String(),
  granted_by: Type.String(),
  granted_at: Type.Integer(),
});
export type GrantRow = Static<typeof GrantRow>;

export const table = defineTable({ name: "plugin_grants", row: GrantRow, key: ["plugin"] });

export const get = (db: Db, plugin: string): GrantRow | undefined => table.get(db, { plugin });
export const upsert = (db: Db, row: GrantRow) => table.insert(db, row, { or: "replace" });
export const remove = (db: Db, plugin: string) => table.remove(db, { plugin });
