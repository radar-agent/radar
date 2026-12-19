// The `wf_loops` table (src/flows/data/migrations/20261221-loops.ts): who runs each ticket's development loop.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable, Nullable } from "../../data/table.ts";

export const LoopRow = Type.Object({
  ticket: Type.String(),
  mode: Type.Union([Type.Literal("code"), Type.Literal("shadow"), Type.Literal("graph")]),
  workflow: Type.String(),
  run: Nullable(Type.String()),
  held_pid: Nullable(Type.Integer()),
  why: Nullable(Type.String()),
  at: Type.Integer(),
});
export type LoopRow = Static<typeof LoopRow>;

export const table = defineTable({ name: "wf_loops", row: LoopRow, key: ["ticket"] });

export const get = (db: Db, ticket: string): LoopRow | undefined => table.get(db, { ticket });
export const insert = (db: Db, row: LoopRow) => table.insert(db, row, { or: "replace" });
export const patch = (db: Db, ticket: string, p: Partial<Omit<LoopRow, "ticket">>) => table.patch(db, { ticket }, p);
export const ofMode = (db: Db, mode: LoopRow["mode"]): LoopRow[] => table.list(db, { mode });
export const ofRun = (db: Db, run: string): LoopRow | undefined => table.find(db, { run });
export const all = (db: Db): LoopRow[] => table.list(db, {});
