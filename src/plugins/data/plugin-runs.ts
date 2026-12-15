// The `plugin_runs` table (src/plugins/data/schema.ts): plugins' commands Radar ran in the background, and how each ended.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable, type InsertOf, Nullable } from "../../data/table.ts";

export const RunRow = Type.Object({
  id: Type.String(),
  plugin: Type.String(),
  job: Nullable(Type.String()),
  command: Type.String(),
  started_by: Type.String(),
  started_at: Type.Integer(),
  pid: Nullable(Type.Integer()),
  ended_at: Nullable(Type.Integer()),
  exit_code: Nullable(Type.Integer()),
  log: Type.String(),
});
export type RunRow = Static<typeof RunRow>;
export type RunInsert = InsertOf<RunRow, "id" | "plugin" | "command" | "started_by" | "started_at" | "log">;

export const table = defineTable({ name: "plugin_runs", row: RunRow, key: ["id"] });

export const get = (db: Db, id: string): RunRow | undefined => table.get(db, { id });
export const insert = (db: Db, row: RunInsert) => table.insert(db, row);
export const patch = (db: Db, id: string, p: Partial<Pick<RunRow, "pid" | "ended_at" | "exit_code">>) => table.patch(db, { id }, p);
/** The latest runs, newest first: of one plugin, or of all. */
export const recent = (db: Db, plugin: string | null, limit = 20): RunRow[] =>
  table.list(db, plugin ? { plugin } : {}, { order: [["started_at", "desc"]], limit });
/** Runs still going (no end recorded). */
export const unfinished = (db: Db): RunRow[] => table.list(db, { ended_at: null }, {});
