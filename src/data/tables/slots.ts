// The `slots` table. The checkout pool: one row per checkout (src/pool/pool.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const SlotRow = Type.Object({
  repo: Type.String(),
  idx: Type.Integer(),
  path: Type.String(),
  state: Type.Union([Type.Literal("free"), Type.Literal("leased"), Type.Literal("broken")]),
  ticket: Nullable(Type.String()),
  leased_at: Nullable(Type.Integer()),
  deps_print: Nullable(Type.String()),
  broken_why: Nullable(Type.String()),
  last_used_at: Nullable(Type.Integer()),
  deps_error: Nullable(Type.String()),
  deps_error_at: Nullable(Type.Integer()),
  stream: Nullable(Type.String()),
  machine: Type.String(),
  /** The process holding a borrowed checkout (withCheckout, withCommitCheckout); null for a run's lease. */
  holder_pid: Nullable(Type.Integer()),
});
export type SlotRow = Static<typeof SlotRow>;
export type SlotInsert = InsertOf<SlotRow, "repo" | "idx" | "path">;
export type SlotPatch = Partial<Omit<SlotRow, "repo" | "idx">>;

export const table = defineTable({ name: "slots", row: SlotRow, key: ["repo", "idx"] });

export const get = (db: Db, key: Pick<SlotRow, "repo" | "idx">): SlotRow | undefined => table.get(db, key);
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: SlotInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, key: Pick<SlotRow, "repo" | "idx">, p: SlotPatch): number => table.patch(db, key, p);
export const remove = (db: Db, key: Pick<SlotRow, "repo" | "idx">): number => table.remove(db, key);
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** A slot as the pool reads it: its columns and its rowid (`num`), a stable number across the machine that names its
 *  docker project and port block. */
export type PoolSlot = Pick<
  SlotRow,
  "repo" | "idx" | "path" | "state" | "ticket" | "leased_at" | "deps_print" | "broken_why" | "last_used_at" | "stream" | "holder_pid"
> & { num: number };

const SLOT_COLS = "repo, idx, path, state, ticket, leased_at, deps_print, broken_why, last_used_at, stream, holder_pid, rowid AS num";

/** Every slot (of `repo`, when given), by repo and index. */
export function poolSlots(db: Db, repo?: string): PoolSlot[] {
  const sql = `SELECT ${SLOT_COLS} FROM slots ${repo ? "WHERE repo = ?" : ""} ORDER BY repo, idx`;
  return (repo ? stmt(db, sql).all(repo) : stmt(db, sql).all()) as PoolSlot[];
}

export function poolSlotOfTicket(db: Db, ticket: string): PoolSlot | undefined {
  return stmt(db, `SELECT ${SLOT_COLS} FROM slots WHERE ticket = ?`).get(ticket) as PoolSlot | undefined;
}

export function poolSlotAt(db: Db, path: string): PoolSlot | undefined {
  return stmt(db, `SELECT ${SLOT_COLS} FROM slots WHERE path = ?`).get(path) as PoolSlot | undefined;
}

/** Slots someone holds or that are broken. */
export function poolSlotsNotFree(db: Db): PoolSlot[] {
  return stmt(db, `SELECT ${SLOT_COLS} FROM slots WHERE state != 'free'`).all() as PoolSlot[];
}
