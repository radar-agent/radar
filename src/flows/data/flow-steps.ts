// The `flow_steps` table (src/flows/data/schema.ts): each step a flow's run took, what it ran, and the state it left by.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../../data/db.ts";
import { defineTable, type InsertOf, Nullable } from "../../data/table.ts";

export const StepRow = Type.Object({
  id: Type.Integer(),
  run: Type.String(),
  step: Type.String(),
  ticket: Nullable(Type.String()),
  child: Nullable(Type.String()),
  status: Type.Union([Type.Literal("running"), Type.Literal("left")]),
  left_on: Nullable(Type.String()),
  next: Nullable(Type.String()),
  /** A branch's parallel step; null for a step of the run itself. */
  of: Nullable(Type.Integer()),
  branch: Nullable(Type.String()),
  ask: Nullable(Type.String()),
  output: Nullable(Type.Record(Type.String(), Type.Unknown())),
  started_at: Type.Integer(),
  ended_at: Nullable(Type.Integer()),
});
export type StepRow = Static<typeof StepRow>;
export type StepInsert = InsertOf<StepRow, "run" | "step" | "status" | "started_at">;

export const table = defineTable({ name: "flow_steps", row: StepRow, key: ["id"], json: ["output"] });

export const get = (db: Db, id: number): StepRow | undefined => table.get(db, { id });
/** Adds a step and returns its id. */
export const insert = (db: Db, row: StepInsert): number => Number(table.insert(db, row).lastInsertRowid);
export const patch = (db: Db, id: number, p: Partial<Omit<StepRow, "id">>) => table.patch(db, { id }, p);
/** A run's steps in the order it took them (branches not included). */
export const ofRun = (db: Db, run: string): StepRow[] => table.list(db, { run, of: null }, { order: [["id", "asc"]] });
/** The step a run is on now. */
export const current = (db: Db, run: string): StepRow | undefined => table.find(db, { run, status: "running", of: null });
/** A parallel step's branches, in the order they started. */
export const branchesOf = (db: Db, step: number): StepRow[] => table.list(db, { of: step }, { order: [["id", "asc"]] });
/** The step waiting on an ask, if a flow asked it. */
export const ofAsk = (db: Db, ask: string): StepRow | undefined => table.find(db, { ask });
/** The step a ticket is, if a flow filed it. */
export const ofTicket = (db: Db, ticket: string): StepRow | undefined => table.find(db, { ticket });

/** Running runs' ticket steps (branches aside: their parallel step decides) whose ticket is done or cancelled, with when it last changed and its newest event (the
 *  flow-moves invariant). */
export function endedTicketSteps(db: Db): { run: string; step: string; ticket: string; status: string; at: number; seq: number }[] {
  return stmt(
    db,
    `SELECT s.run, s.step, s.ticket, t.status, t.updated_at AS at,
            COALESCE((SELECT MAX(e.seq) FROM events e WHERE e.ticket = t.id), 0) AS seq
       FROM flow_steps s JOIN flow_runs r ON r.id = s.run JOIN tickets t ON t.id = s.ticket
      WHERE s.status = 'running' AND s.of IS NULL AND r.status = 'running' AND t.status IN ('done', 'cancelled')`,
  ).all() as { run: string; step: string; ticket: string; status: string; at: number; seq: number }[];
}
