// The `fit_settings` table (src/fit/data/migrations/): the person's settings for choosing by fit, one row per key.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable } from "../../data/table.ts";

export const SettingRow = Type.Object({ key: Type.String(), value: Type.Unknown(), by: Type.String(), at: Type.Integer() });
export type SettingRow = Static<typeof SettingRow>;

export const table = defineTable({ name: "fit_settings", row: SettingRow, key: ["key"], json: ["value"] });

export const get = (db: Db, key: string): SettingRow | undefined => table.get(db, { key });
export const put = (db: Db, row: SettingRow) => table.insert(db, row, { or: "replace" });
