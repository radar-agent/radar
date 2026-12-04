// The `tool_calls` table. Each worker run's tool calls as signatures, for the stuck detector (src/policy/stuck.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf } from "../table.ts";

export const ToolCallRow = Type.Object({
  seq: Type.Integer(),
  ticket: Type.String(),
  epoch: Type.Integer(),
  sig: Type.String(),
  what: Type.String(),
  kind: Type.String(),
  at: Type.Integer(),
  done_at: Type.Union([Type.Integer(), Type.Null()]),
});
export type ToolCallRow = Static<typeof ToolCallRow>;
export type ToolCallInsert = InsertOf<ToolCallRow, "ticket" | "epoch" | "sig" | "what" | "kind" | "at">;
export type ToolCallPatch = Partial<Omit<ToolCallRow, "seq">>;

export const table = defineTable({ name: "tool_calls", row: ToolCallRow, key: ["seq"] });

export const get = (db: Db, seq: number): ToolCallRow | undefined => table.get(db, { seq });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: ToolCallInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, seq: number, p: ToolCallPatch): number => table.patch(db, { seq }, p);
export const remove = (db: Db, seq: number): number => table.remove(db, { seq });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** A run's calls since its last progress or reset, newest first (at most 40). */
export function sinceProgress(db: Db, ticket: string, epoch: number): Pick<ToolCallRow, "sig" | "kind">[] {
  return stmt(
    db,
    `SELECT sig, kind FROM tool_calls WHERE ticket = ? AND epoch = ? AND seq > COALESCE((SELECT MAX(seq) FROM tool_calls WHERE ticket = ? AND epoch = ? AND kind IN ('progress','reset')), 0) ORDER BY seq DESC LIMIT 40`,
  ).all(ticket, epoch, ticket, epoch) as Pick<ToolCallRow, "sig" | "kind">[];
}

/** A run's last `n` steps (resets left out), newest first. */
export function recentSteps(db: Db, ticket: string, epoch: number, n: number): Pick<ToolCallRow, "what" | "kind">[] {
  return stmt(db, "SELECT what, kind FROM tool_calls WHERE ticket = ? AND epoch = ? AND kind != 'reset' ORDER BY seq DESC LIMIT ?").all(
    ticket,
    epoch,
    n,
  ) as Pick<ToolCallRow, "what" | "kind">[];
}

/** When the run last did anything through a tool: its newest call, or a result that came back since, or null. */
export function lastAt(db: Db, ticket: string, epoch: number): number | null {
  return (
    stmt(db, "SELECT MAX(MAX(at), COALESCE(MAX(done_at), 0)) AS at FROM tool_calls WHERE ticket = ? AND epoch = ?").get(ticket, epoch) as {
      at: number | null;
    }
  ).at;
}

/** A call's result came back: the run's oldest call still waiting for one with any of these signatures, else its
 *  oldest waiting call (a result whose call can't be told apart still ends one). Returns how many it marked (0 or 1). */
export function settle(db: Db, ticket: string, epoch: number, sigs: string[], at: number): number {
  const open = `SELECT seq FROM tool_calls WHERE ticket = ? AND epoch = ? AND done_at IS NULL AND kind IN ('call','progress')`;
  const bySig = stmt(
    db,
    `UPDATE tool_calls SET done_at = ? WHERE seq = (${open} AND sig IN (SELECT value FROM json_each(?)) ORDER BY seq LIMIT 1)`,
  ).run(at, ticket, epoch, JSON.stringify(sigs));
  if (Number(bySig.changes)) return 1;
  return Number(stmt(db, `UPDATE tool_calls SET done_at = ? WHERE seq = (${open} ORDER BY seq LIMIT 1)`).run(at, ticket, epoch).changes);
}

/** How near together calls must start to be one batch (an agent's parallel calls start within a few seconds). */
export const BATCH_MS = 60_000;

/** The run's oldest call still waiting for its result, among its newest batch: a call older than that whose result
 *  never came (a harness that missed one) isn't counted once the agent has moved on. Null: none in flight. */
export function inFlight(db: Db, ticket: string, epoch: number): Pick<ToolCallRow, "what" | "at"> | null {
  return (
    (stmt(
      db,
      `SELECT what, at FROM tool_calls WHERE ticket = ? AND epoch = ? AND done_at IS NULL AND kind IN ('call','progress')
         AND at >= (SELECT MAX(at) FROM tool_calls WHERE ticket = ? AND epoch = ? AND kind IN ('call','progress')) - ?
       ORDER BY seq LIMIT 1`,
    ).get(ticket, epoch, ticket, epoch, BATCH_MS) as Pick<ToolCallRow, "what" | "at"> | undefined) ?? null
  );
}
