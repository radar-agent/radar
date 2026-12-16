// The `flow_runs` table (src/flows/data/schema.ts): each run of a flow, and where it got to.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../../data/db.ts";
import { defineTable, type InsertOf, Nullable } from "../../data/table.ts";
import { FlowBody } from "./flow-versions.ts";

export const RunStatus = Type.Union([Type.Literal("running"), Type.Literal("ended"), Type.Literal("stuck"), Type.Literal("stopped")]);

export const RunRow = Type.Object({
  id: Type.String(),
  flow: Type.String(),
  version: Type.Integer(),
  body: FlowBody,
  parent: Nullable(Type.Integer()),
  title: Type.String(),
  brief: Type.String(),
  repo: Nullable(Type.String()),
  stream: Nullable(Type.String()),
  by: Type.String(),
  status: RunStatus,
  exit: Nullable(Type.String()),
  why: Nullable(Type.String()),
  steps: Type.Integer(),
  /** Named values the run started with: its flow's inputs, a trigger's, or a parent step's. */
  input: Type.Record(Type.String(), Type.String()),
  /** `<flow>#<n>`: the trigger that started it; null when started by hand or by another flow. */
  trigger: Nullable(Type.String()),
  /** The version of every flow it may run, fixed when its top run started: a change made since never reaches it. */
  pins: Type.Record(Type.String(), Type.Integer()),
  started_at: Type.Integer(),
  ended_at: Nullable(Type.Integer()),
});
export type RunRow = Static<typeof RunRow>;
export type RunInsert = InsertOf<RunRow, "id" | "flow" | "version" | "body" | "title" | "by" | "status" | "started_at">;

export const table = defineTable({ name: "flow_runs", row: RunRow, key: ["id"], json: ["body", "input", "pins"], prose: ["brief"] });

export const get = (db: Db, id: string): RunRow | undefined => table.get(db, { id });
export const exists = table.exists;
export const insert = (db: Db, row: RunInsert) => table.insert(db, row);
export const patch = (db: Db, id: string, p: Partial<Omit<RunRow, "id">>) => table.patch(db, { id }, p);
export const running = (db: Db): RunRow[] => table.list(db, { status: "running" }, { order: [["started_at", "asc"]] });
/** Runs, newest first: of one flow, or every flow's; only those a step of another run started, or only those none did. */
export const recent = (db: Db, o: { flow?: string; limit?: number } = {}): RunRow[] =>
  table.list(db, o.flow ? { flow: o.flow } : {}, { order: [["started_at", "desc"]], limit: o.limit ?? 50 });
export const childOf = (db: Db, step: number): RunRow | undefined => table.find(db, { parent: step });
/** How many runs a trigger started since `since`. */
export const startedBy = (db: Db, trigger: string, since: number): number =>
  (stmt(db, "SELECT COUNT(*) AS n FROM flow_runs WHERE trigger = ? AND started_at >= ?").get(trigger, since) as { n: number }).n;
/** Whether a run a trigger started is still running. */
export const triggerRunning = (db: Db, trigger: string): boolean => table.exists(db, { trigger, status: "running" });
