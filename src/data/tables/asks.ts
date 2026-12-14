// The `asks` table. Questions put up the chain, worker -> lead -> person (src/inbox/asks.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const AskRow = Type.Object({
  id: Type.String(),
  ticket: Nullable(Type.String()),
  question: Type.String(),
  why: Type.String(),
  options: Type.Array(Type.Object({ choice: Type.String(), cost: Type.Optional(Type.String()), risk: Type.Optional(Type.String()) })),
  recommend: Nullable(Type.Integer()),
  context: Type.Array(Type.String()),
  status: Type.Union([Type.Literal("open"), Type.Literal("answered"), Type.Literal("withdrawn")]),
  answer: Nullable(Type.String()),
  choice: Nullable(Type.Integer()),
  asked_by: Type.String(),
  created_at: Type.Integer(),
  answered_by: Nullable(Type.String()),
  answered_at: Nullable(Type.Integer()),
  /** Who answers it now: the lead (first, for an agent's ask) or the person. */
  for_whom: Type.Union([Type.Literal("lead"), Type.Literal("person")]),
  escalated_at: Nullable(Type.Integer()),
  escalated_why: Nullable(Type.String()),
});
export type AskRow = Static<typeof AskRow>;
export type AskInsert = InsertOf<AskRow, "id" | "question" | "asked_by" | "created_at">;
export type AskPatch = Partial<Omit<AskRow, "id">>;

export const table = defineTable({
  name: "asks",
  row: AskRow,
  key: ["id"],
  json: ["options", "context"],
  prose: ["question", "why", "answer"],
});

export const get = (db: Db, id: string): AskRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: AskInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, id: string, p: AskPatch): number => table.patch(db, { id }, p);
export const remove = (db: Db, id: string): number => table.remove(db, { id });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** Passes an open ask on to the person, keeping its recommendation unless a new one is given. */
export const escalate = (db: Db, id: string, at: number, why: string, recommend: number | null) =>
  stmt(db, "UPDATE asks SET for_whom = 'person', escalated_at = ?, escalated_why = ?, recommend = COALESCE(?, recommend) WHERE id = ?").run(
    at,
    why,
    recommend,
    id,
  );

/** Asks still the lead's to answer, asked at or before `before`, oldest first. */
export const staleForLead = (db: Db, before: number) =>
  stmt(db, "SELECT id FROM asks WHERE status = 'open' AND for_whom = 'lead' AND created_at <= ? ORDER BY created_at").all(before) as {
    id: string;
  }[];
