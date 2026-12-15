// The `plugin_settings` table (src/plugins/data/schema.ts): a plugin's settings that aren't secrets.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable } from "../../data/table.ts";

export const SettingRow = Type.Object({
  plugin: Type.String(),
  key: Type.String(),
  value: Type.String(),
  set_by: Type.String(),
  set_at: Type.Integer(),
});
export type SettingRow = Static<typeof SettingRow>;

export const table = defineTable({ name: "plugin_settings", row: SettingRow, key: ["plugin", "key"] });

export const get = (db: Db, plugin: string, key: string): SettingRow | undefined => table.get(db, { plugin, key });
export const of = (db: Db, plugin: string): SettingRow[] => table.list(db, { plugin }, { order: [["key", "asc"]] });
export const upsert = (db: Db, row: SettingRow) => table.insert(db, row, { or: "replace" });
export const remove = (db: Db, plugin: string, key: string) => table.remove(db, { plugin, key });
