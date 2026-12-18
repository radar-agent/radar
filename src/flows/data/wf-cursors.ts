// The `wf_cursors` table: where reading a source of events into the inbox got to (`log`: Radar's event log).

import { Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable } from "../../data/table.ts";

export const CursorRow = Type.Object({ name: Type.String(), seq: Type.Integer() });

export const table = defineTable({ name: "wf_cursors", row: CursorRow, key: ["name"] });

export const get = (db: Db, name: string): number | null => table.get(db, { name })?.seq ?? null;
export const set = (db: Db, name: string, seq: number) => table.insert(db, { name, seq }, { or: "replace" });
