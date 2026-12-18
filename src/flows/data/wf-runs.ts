// The `wf_runs` table: each run of a workflow, pinned to the version (and the document) it started on.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../../data/db.ts";
import { defineTable, type InsertOf, Nullable } from "../../data/table.ts";
import type { Doc } from "../../lib/workflow-doc.ts";

export const RunStatus = Type.Union([Type.Literal("running"), Type.Literal("ended"), Type.Literal("stuck"), Type.Literal("stopped")]);
export type RunStatus = Static<typeof RunStatus>;

export const RunRow = Type.Object({
  id: Type.String(),
  workflow: Type.String(),
  version: Type.Integer(),
  doc: Type.Unsafe<Doc>(Type.Object({})),
  parent: Nullable(Type.Integer()),
  title: Type.String(),
  brief: Type.String(),
  repo: Nullable(Type.String()),
  stream: Nullable(Type.String()),
  by: Type.String(),
  status: RunStatus,
  ended_by: Nullable(Type.String()),
  why: Nullable(Type.String()),
  stuck_at: Nullable(Type.String()),
  input: Type.Record(Type.String(), Type.Unknown()),
  trigger: Nullable(Type.String()),
  steps: Type.Integer(),
  started_at: Type.Integer(),
  ended_at: Nullable(Type.Integer()),
  forget_at: Nullable(Type.Integer()),
  forgotten: Type.Integer(),
});
export type RunRow = Static<typeof RunRow>;
export type RunInsert = InsertOf<RunRow, "id" | "workflow" | "version" | "doc" | "title" | "by" | "status" | "started_at">;

export const table = defineTable({ name: "wf_runs", row: RunRow, key: ["id"], json: ["doc", "input"], prose: ["brief"] });

export const get = (db: Db, id: string): RunRow | undefined => table.get(db, { id });
export const exists = table.exists;
export const insert = (db: Db, row: RunInsert) => table.insert(db, row);
export const patch = (db: Db, id: string, p: Partial<Omit<RunRow, "id">>) => table.patch(db, { id }, p);
export const running = (db: Db): RunRow[] => table.list(db, { status: "running" }, { order: [["started_at", "asc"]] });
/** Runs, newest first: of one workflow, or every one's. */
export const recent = (db: Db, o: { workflow?: string; limit?: number; since?: number } = {}): RunRow[] =>
  table
    .list(db, o.workflow ? { workflow: o.workflow } : {}, { order: [["started_at", "desc"]], limit: o.limit ?? 50 })
    .filter((r) => o.since === undefined || r.started_at >= o.since);
/** Every run of a workflow since `since`, oldest first: what its numbers are read from. */
export const since = (db: Db, workflow: string, since: number): RunRow[] =>
  (
    stmt(db, "SELECT * FROM wf_runs WHERE workflow = ? AND started_at >= ? ORDER BY started_at").all(workflow, since) as Record<
      string,
      never
    >[]
  ).map((r) => table.decode(r) as RunRow);
export const childOf = (db: Db, exec: number): RunRow | undefined => table.find(db, { parent: exec });
/** How many runs a trigger started since `since`. */
export const startedBy = (db: Db, workflow: string, trigger: string, since: number): number =>
  (
    stmt(db, "SELECT COUNT(*) AS n FROM wf_runs WHERE workflow = ? AND trigger = ? AND started_at >= ?").get(workflow, trigger, since) as {
      n: number;
    }
  ).n;
export const triggerRunning = (db: Db, workflow: string, trigger: string): boolean =>
  table.exists(db, { workflow, trigger, status: "running" });
/** Runs whose sensitive values are due to be forgotten. */
export const dueToForget = (db: Db, now: number): RunRow[] =>
  (
    stmt(db, "SELECT * FROM wf_runs WHERE forgotten = 0 AND forget_at IS NOT NULL AND forget_at <= ? AND status != 'running'").all(
      now,
    ) as Record<string, never>[]
  ).map((r) => table.decode(r) as RunRow);
/** Whether a version's guardrails were already found broken (`flow_guardrail_broken`): each version is judged once. */
export const judged = (db: Db, workflow: string, version: number): boolean =>
  stmt(
    db,
    "SELECT 1 FROM events WHERE kind = 'flow_guardrail_broken' AND json_extract(payload, '$.flow') = ? AND json_extract(payload, '$.version') = ? LIMIT 1",
  ).get(workflow, version) !== undefined;
