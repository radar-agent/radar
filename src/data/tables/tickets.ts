// The `tickets` table. Tickets: the unit of work humans and agents share (src/tasks/tickets.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { unwrapProse } from "../../lib/prose.ts";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf, Nullable, type Raw } from "../table.ts";

/** Stored statuses (src/tasks/tickets.ts STATUSES) and types (TYPES). */
export const TicketStatus = Type.Union([
  Type.Literal("backlog"),
  Type.Literal("todo"),
  Type.Literal("in_progress"),
  Type.Literal("review"),
  Type.Literal("done"),
  Type.Literal("cancelled"),
]);
export const TicketType = Type.Union([Type.Literal("task"), Type.Literal("bug"), Type.Literal("epic"), Type.Literal("chore")]);

export const TicketRow = Type.Object({
  id: Type.String(),
  title: Type.String(),
  type: TicketType,
  status: TicketStatus,
  priority: Type.Integer(),
  repo: Nullable(Type.String()),
  base: Nullable(Type.String()),
  branch: Nullable(Type.String()),
  brief: Type.String(),
  handoff: Type.String(),
  acceptance: Type.Array(Type.Object({ text: Type.String(), done: Type.Boolean() })),
  labels: Type.Array(Type.String()),
  assignee: Nullable(Type.String()),
  claimed_by: Nullable(Type.String()),
  claim_epoch: Type.Integer(),
  lease_expires_at: Nullable(Type.Integer()),
  attempts: Type.Integer(),
  last_error: Nullable(Type.String()),
  defer_until: Nullable(Type.Integer()),
  close_reason: Nullable(Type.String()),
  created_by: Type.String(),
  created_at: Type.Integer(),
  updated_at: Type.Integer(),
  role: Nullable(Type.String()),
  /** What it was filed as (src/tasks/stages.ts): null for its own work, build in a repo or research outside one. */
  stage: Nullable(Type.String()),
  outcome: Nullable(Type.String()),
  risk: Nullable(Type.String()),
  effort: Nullable(Type.String()),
  effort_why: Nullable(Type.String()),
  land: Nullable(Type.String()),
  model: Nullable(Type.String()),
  last_machine: Nullable(Type.String()),
  owns_trunk: Nullable(Type.String()),
  stream: Nullable(Type.String()),
  backlog_why: Nullable(Type.String()),
  /** 1 while the run that holds it (in_progress, unclaimed) waits for a worker: the conductor claims it as it would a
   *  todo ticket. */
  wants_worker: Type.Integer(),
});
export type TicketRow = Static<typeof TicketRow>;
export type TicketInsert = InsertOf<TicketRow, "id" | "title" | "created_by" | "created_at" | "updated_at">;
export type TicketPatch = Partial<Omit<TicketRow, "id">>;

export const table = defineTable({
  name: "tickets",
  row: TicketRow,
  key: ["id"],
  json: ["acceptance", "labels"],
  prose: ["brief", "handoff"],
});

export const get = (db: Db, id: string): TicketRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: TicketInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, id: string, p: TicketPatch): number => table.patch(db, { id }, p);
export const remove = (db: Db, id: string): number => table.remove(db, { id });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** A queued proposal stops being one (src/tasks/tickets.ts setStatus): its labels without `proposed`, and the lead no
 *  longer its assignee. */
export function unpropose(db: Db, id: string, labels: string[]): void {
  stmt(db, "UPDATE tickets SET labels = ?, assignee = CASE WHEN assignee = 'lead' THEN NULL ELSE assignee END WHERE id = ?").run(
    JSON.stringify(labels),
    id,
  );
}

/** The row half of a status move (src/tasks/tickets.ts setStatus): the reset flags clear attempts, the deferral and
 *  the last error when set. */
export function setStatusRow(
  db: Db,
  id: string,
  r: { status: string; now: number; closeReason: string | null; unpark: boolean; backlogWhy: string | null },
): void {
  stmt(
    db,
    `UPDATE tickets SET status = ?, updated_at = ?, close_reason = ?, wants_worker = 0,
       attempts = CASE WHEN ? THEN 0 ELSE attempts END,
       defer_until = CASE WHEN ? THEN NULL ELSE defer_until END,
       last_error = CASE WHEN ? THEN NULL ELSE last_error END,
       backlog_why = ?
     WHERE id = ?`,
  ).run(r.status, r.now, r.closeReason, r.unpark ? 1 : 0, r.unpark ? 1 : 0, r.unpark ? 1 : 0, r.backlogWhy, id);
}

/** Leases `id` if it's still claimable (todo, or in_progress with its run wanting a worker; not an epic; unclaimed or its
 *  lease expired): bumps the epoch, clears the want and sets the branch
 *  once. The number of rows changed: 1 won the claim. */
export function claimRow(db: Db, id: string, worker: string, until: number, branch: string, now: number): number {
  return Number(
    stmt(
      db,
      `UPDATE tickets SET status = 'in_progress', wants_worker = 0, claimed_by = ?, claim_epoch = claim_epoch + 1,
           lease_expires_at = ?, branch = COALESCE(branch, ?), updated_at = ?
         WHERE id = ? AND (status = 'todo' OR (status = 'in_progress' AND wants_worker = 1)) AND type != 'epic'
           AND (claimed_by IS NULL OR lease_expires_at < ?)`,
    ).run(worker, until, branch, now, id, now).changes,
  );
}

/** Ends a claim's row (src/tasks/tickets.ts release): the lease goes; a null handoff keeps the old one. `wants`: the
 *  run that holds it still waits for a worker (one that failed). */
export function releaseRow(
  db: Db,
  id: string,
  r: {
    status: string;
    attempts: number;
    deferUntil: number | null;
    lastError: string | null;
    handoff: string | null;
    now: number;
    wants?: boolean;
  },
): void {
  stmt(
    db,
    `UPDATE tickets SET status = ?, claimed_by = NULL, lease_expires_at = NULL, attempts = ?, defer_until = ?,
         last_error = ?, handoff = COALESCE(?, handoff), updated_at = ?, wants_worker = ? WHERE id = ?`,
  ).run(r.status, r.attempts, r.deferUntil, r.lastError, r.handoff === null ? null : unwrapProse(r.handoff), r.now, r.wants ? 1 : 0, id);
}

/** The ticket a worker is on that works `branch` in `repo` now (a live claim), or null. */
export const workingBranch = (db: Db, repo: string, branch: string): string | null =>
  (
    stmt(db, "SELECT id FROM tickets WHERE repo = ? AND branch = ? AND claimed_by IS NOT NULL AND status = 'in_progress' LIMIT 1").get(
      repo,
      branch,
    ) as { id: string } | undefined
  )?.id ?? null;

/** Claimed tickets whose lease ran out before `now`. */
export function staleClaims(db: Db, now: number): TicketRow[] {
  return (
    stmt(db, "SELECT * FROM tickets WHERE status = 'in_progress' AND claimed_by IS NOT NULL AND lease_expires_at < ?").all(now) as Raw[]
  ).map(table.decode);
}

/** Sets risk, effort and why; a null leaves that field as it was. */
export function setRisk(db: Db, id: string, risk: string | null, effort: string | null, why: string | null): void {
  stmt(
    db,
    "UPDATE tickets SET risk = COALESCE(?, risk), effort = COALESCE(?, effort), effort_why = COALESCE(?, effort_why) WHERE id = ?",
  ).run(risk, effort, why, id);
}

/** Writes a ticket's mirror on a worker machine (src/node/node.ts): the columns this database has that `row` names, the
 *  ticket replaced whole. Objects are stored as JSON, booleans as 0/1, undefined as NULL. Foreign keys are off for it
 *  (the machine has none of the ticket's relations or repo rows). */
export function replaceMirror(db: Db, row: Record<string, unknown>): void {
  const cols = (stmt(db, "PRAGMA table_info(tickets)").all() as { name: string }[]).map((r) => r.name);
  const keys = cols.filter((k) => k in row);
  const value = (v: unknown) =>
    v === undefined ? null : typeof v === "object" && v !== null ? JSON.stringify(v) : typeof v === "boolean" ? (v ? 1 : 0) : v;
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    stmt(db, `INSERT OR REPLACE INTO tickets (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(
      ...keys.map((k) => value(row[k]) as string | number | null),
    );
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}
