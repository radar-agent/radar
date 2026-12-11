// The `workflow_versions` table (src/workflows/data/schema.ts): every version of every workflow, with who made it and
// why.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable } from "../../data/table.ts";

export const VersionRow = Type.Object({
  name: Type.String(),
  version: Type.Integer(),
  body: Type.String(),
  by: Type.String(),
  at: Type.Integer(),
  why: Type.String(),
});
export type VersionRow = Static<typeof VersionRow>;

export const table = defineTable({ name: "workflow_versions", row: VersionRow, key: ["name", "version"] });

export const get = (db: Db, name: string, version: number): VersionRow | undefined => table.get(db, { name, version });
/** A workflow's versions, newest first. */
export const of = (db: Db, name: string): VersionRow[] => table.list(db, { name }, { order: [["version", "desc"]] });
export const insert = (db: Db, row: VersionRow) => table.insert(db, row);
/** The newest version number a workflow has had, kept after it's removed so a new one with its name goes on from it. */
export const latest = (db: Db, name: string): number =>
  table.list(db, { name }, { order: [["version", "desc"]], limit: 1 })[0]?.version ?? 0;
