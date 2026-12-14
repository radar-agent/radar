// The `commitments` table. Promises made somewhere: who owes what, by when (src/memory/commitments.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const CommitmentRow = Type.Object({
  id: Type.String(),
  text: Type.String(),
  owner: Type.String(),
  mine: Type.Integer(), // 1 when the person Radar works for owes it
  due_at: Nullable(Type.Integer()),
  status: Type.Union([Type.Literal("open"), Type.Literal("done"), Type.Literal("dropped")]),
  source: Nullable(Type.String()),
  quote: Type.String(),
  ticket: Nullable(Type.String()),
  created_by: Type.String(),
  created_at: Type.Integer(),
  updated_at: Type.Integer(),
  done_at: Nullable(Type.Integer()),
});
export type CommitmentRow = Static<typeof CommitmentRow>;
export type CommitmentInsert = InsertOf<CommitmentRow, "id" | "text" | "owner" | "created_by" | "created_at" | "updated_at">;
export type CommitmentPatch = Partial<Omit<CommitmentRow, "id">>;

export const table = defineTable({ name: "commitments", row: CommitmentRow, key: ["id"], prose: ["text"] });

export const get = (db: Db, id: string): CommitmentRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: CommitmentInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, id: string, p: CommitmentPatch): number => table.patch(db, { id }, p);
export const remove = (db: Db, id: string): number => table.remove(db, { id });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** Commitments by filter, open first, then soonest due (undated last), then newest; at most 500. */
export function listOrdered(db: Db, o: { status?: string; mine?: boolean; source?: string; dueBefore?: number } = {}): CommitmentRow[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (o.status) {
    where.push("status = ?");
    args.push(o.status);
  }
  if (o.mine !== undefined) {
    where.push("mine = ?");
    args.push(o.mine ? 1 : 0);
  }
  if (o.source) {
    where.push("source = ?");
    args.push(o.source);
  }
  if (o.dueBefore !== undefined) {
    where.push("due_at IS NOT NULL AND due_at <= ?");
    args.push(o.dueBefore);
  }
  return stmt(
    db,
    `SELECT * FROM commitments ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY status = 'open' DESC, due_at IS NULL, due_at, created_at DESC LIMIT 500`,
  ).all(...args) as CommitmentRow[];
}
