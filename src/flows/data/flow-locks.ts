// The `flow_locks` table (src/flows/data/schema.ts): the flows the person locked, which only the person changes.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable } from "../../data/table.ts";

export const LockRow = Type.Object({ name: Type.String(), by: Type.String(), at: Type.Integer() });
export type LockRow = Static<typeof LockRow>;

export const table = defineTable({ name: "flow_locks", row: LockRow, key: ["name"] });

export const get = (db: Db, name: string): LockRow | undefined => table.get(db, { name });
export const insert = (db: Db, row: LockRow) => table.insert(db, row, { or: "replace" });
export const remove = (db: Db, name: string) => table.remove(db, { name });
