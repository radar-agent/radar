// The `wf_versions` table (src/flows/data/migrations/20261218-workflow-language.ts): every version of every workflow,
// with who made it, why, and what it was meant to do. A version never changes once written.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../../data/db.ts";
import { defineTable, type InsertOf, Nullable } from "../../data/table.ts";
import type { Doc } from "../../lib/workflow-doc.ts";

export const VersionRow = Type.Object({
  name: Type.String(),
  version: Type.Integer(),
  doc: Nullable(Type.Unsafe<Doc>(Type.Object({}))),
  by: Type.String(),
  at: Type.Integer(),
  why: Type.String(),
  hypothesis: Nullable(Type.String()),
  parent: Nullable(Type.Integer()),
});
export type VersionRow = Static<typeof VersionRow>;

export const table = defineTable({
  name: "wf_versions",
  row: VersionRow,
  key: ["name", "version"],
  json: ["doc"],
  prose: ["why", "hypothesis"],
});

export const get = (db: Db, name: string, version: number): VersionRow | undefined => table.get(db, { name, version });
/** A workflow's versions, newest first. */
export const of = (db: Db, name: string): VersionRow[] => table.list(db, { name }, { order: [["version", "desc"]] });
export const insert = (db: Db, row: InsertOf<VersionRow, "name" | "version" | "by" | "at" | "why">) => table.insert(db, row);
export const latest = (db: Db, name: string): VersionRow | undefined =>
  table.list(db, { name }, { order: [["version", "desc"]], limit: 1 })[0];
/** Every workflow's name, in order. */
export const names = (db: Db): string[] =>
  (stmt(db, "SELECT DISTINCT name FROM wf_versions ORDER BY name").all() as { name: string }[]).map((r) => r.name);
