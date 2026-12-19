// The `workflows` table (src/workflows/data/schema.ts): each workflow as it is now.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable, type InsertOf } from "../../data/table.ts";

export const When = Type.Object({
  /** A regex: a failing check on the work's PR has a name that matches. */
  checks: Type.Optional(Type.String()),
  /** Any of these labels on the ticket. */
  labels: Type.Optional(Type.Array(Type.String())),
  /** A regex on the ticket's title. */
  title: Type.Optional(Type.String()),
  /** Any of these states holds for the work (src/prs/work-types.ts): the ticket's own, or its PR's. */
  state: Type.Optional(Type.Array(Type.String())),
});
export type When = Static<typeof When>;

export const Rule = Type.Object({ role: Type.String(), when: Type.Optional(When) });
export type Rule = Static<typeof Rule>;

/** Who runs the development loop for the workflow's streams and repos, and which development workflow (a flow) its
 *  tickets run; unset: the next workflow that says, else the graph and `development`. */
export const Loop = Type.Object({
  mode: Type.Optional(Type.Union([Type.Literal("code"), Type.Literal("shadow"), Type.Literal("graph")])),
  development: Type.Optional(Type.String()),
});
export type Loop = Static<typeof Loop>;

export const WorkflowRow = Type.Object({
  name: Type.String(),
  version: Type.Integer(),
  title: Type.String(),
  about: Type.String(),
  streams: Type.Array(Type.String()),
  repos: Type.Array(Type.String()),
  stages: Type.Record(Type.String(), Type.Array(Rule)),
  loop: Loop,
  locked: Type.Integer(),
  off: Type.Integer(),
  created_by: Type.String(),
  created_at: Type.Integer(),
  updated_by: Type.String(),
  updated_at: Type.Integer(),
});
export type WorkflowRow = Static<typeof WorkflowRow>;
export type WorkflowInsert = InsertOf<
  WorkflowRow,
  "name" | "version" | "title" | "created_by" | "created_at" | "updated_by" | "updated_at"
>;

export const table = defineTable({ name: "workflows", row: WorkflowRow, key: ["name"], json: ["streams", "repos", "stages", "loop"] });

export const get = (db: Db, name: string): WorkflowRow | undefined => table.get(db, { name });
export const list = (db: Db): WorkflowRow[] => table.list(db, {}, { order: [["name", "asc"]] });
export const insert = (db: Db, row: WorkflowInsert) => table.insert(db, row);
export const patch = (db: Db, name: string, p: Partial<Omit<WorkflowRow, "name">>) => table.patch(db, { name }, p);
export const remove = (db: Db, name: string) => table.remove(db, { name });
