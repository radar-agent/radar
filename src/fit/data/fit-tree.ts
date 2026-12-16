// The `fit_tree` table (src/fit/data/migrations/): the tickets in each tree of work fit reduced or split, and where
// each stands.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../../data/db.ts";
import { defineTable, type InsertOf, Nullable } from "../../data/table.ts";

export const PARTS = ["root", "chunk", "research", "plan", "split", "check"] as const;
export type Part = (typeof PARTS)[number];

export const NodeRow = Type.Object({
  ticket: Type.String(),
  root: Type.String(),
  parent: Nullable(Type.String()),
  depth: Type.Integer(),
  part: Type.Unsafe<Part>(Type.String()),
  files: Type.Array(Type.String()),
  state: Nullable(Type.String()),
  axis: Nullable(Type.String()),
  before: Nullable(Type.Object({ difficulty: Type.Number(), size: Nullable(Type.Number()) })),
  reduces: Type.Integer(),
  ask: Nullable(Type.String()),
  found: Type.Integer(),
  at: Type.Integer(),
  updated_at: Type.Integer(),
});
export type NodeRow = Static<typeof NodeRow>;
export type NodeInsert = InsertOf<NodeRow, "ticket" | "root" | "depth" | "part" | "at" | "updated_at">;

export const table = defineTable({ name: "fit_tree", row: NodeRow, key: ["ticket"], json: ["files", "before"] });

export const get = (db: Db, ticket: string): NodeRow | undefined => table.get(db, { ticket });
export const insert = (db: Db, row: NodeInsert) => table.insert(db, row);
export const patch = (db: Db, ticket: string, p: Partial<Omit<NodeRow, "ticket">>) => table.patch(db, { ticket }, p);
/** Every ticket in the tree, oldest first. */
export const ofRoot = (db: Db, root: string): NodeRow[] => table.list(db, { root }, { order: [["at", "asc"]] });
/** The tickets fit filed for `parent`, oldest first. */
export const childrenOf = (db: Db, parent: string): NodeRow[] => table.list(db, { parent }, { order: [["at", "asc"]] });
/** Helpers not yet read and roots or chunks fit is waiting on: what the tree job looks at each pass. */
export const open = (db: Db): NodeRow[] =>
  (
    stmt(
      db,
      `SELECT * FROM fit_tree
        WHERE (part IN ('split', 'check', 'plan') AND state IS NULL)
           OR (part IN ('root', 'chunk') AND state IN ('split', 'checking', 'asked'))
           OR (part = 'chunk' AND found = 0)
        ORDER BY at`,
    ).all() as Record<string, never>[]
  ).map((r) => table.decode(r) as NodeRow);
