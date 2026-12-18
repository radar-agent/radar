// The `wf_execs` table: each run of a node, in its run and scope, with the outcome it ended by. A row keeps where each
// input came from, never the value; every number about a workflow is read from these rows.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../../data/db.ts";
import { defineTable, type InsertOf, Nullable } from "../../data/table.ts";

export const ExecStatus = Type.Union([Type.Literal("running"), Type.Literal("ended"), Type.Literal("skipped"), Type.Literal("cancelled")]);
export type ExecStatus = Static<typeof ExecStatus>;

export const ExecRow = Type.Object({
  id: Type.Integer(),
  run: Type.String(),
  node: Type.String(),
  scope: Type.String(),
  attempt: Type.Integer(),
  type: Type.String(),
  status: ExecStatus,
  outcome: Nullable(Type.String()),
  inputs: Type.Record(Type.String(), Type.Unknown()),
  outputs: Type.Record(Type.String(), Type.Unknown()),
  job: Type.Record(Type.String(), Type.Unknown()),
  handoff: Nullable(Type.String()),
  error: Nullable(Type.String()),
  contract: Nullable(Type.Array(Type.String())),
  started_at: Type.Integer(),
  ended_at: Nullable(Type.Integer()),
});
export type ExecRow = Static<typeof ExecRow>;

export const table = defineTable({
  name: "wf_execs",
  row: ExecRow,
  key: ["id"],
  json: ["inputs", "outputs", "job", "contract"],
  prose: ["handoff"],
});

export const get = (db: Db, id: number): ExecRow | undefined => table.get(db, { id });
export function insert(db: Db, row: InsertOf<ExecRow, "run" | "node" | "type" | "status" | "started_at">): number {
  return Number(table.insert(db, row).lastInsertRowid);
}
export const patch = (db: Db, id: number, p: Partial<Omit<ExecRow, "id">>) => table.patch(db, { id }, p);
/** A run's node runs, in the order they started. */
export const ofRun = (db: Db, run: string): ExecRow[] => table.list(db, { run }, { order: [["id", "asc"]] });
export const runningOf = (db: Db, run: string): ExecRow[] => table.list(db, { run, status: "running" }, { order: [["id", "asc"]] });
/** The node run waiting on a ticket, if one is. */
export const byTicket = (db: Db, ticket: string): ExecRow | undefined =>
  (() => {
    const r = stmt(db, "SELECT * FROM wf_execs WHERE json_extract(job, '$.ticket') = ? ORDER BY id DESC LIMIT 1").get(ticket) as
      | Record<string, never>
      | undefined;
    return r ? (table.decode(r) as ExecRow) : undefined;
  })();
/** Every node run of the given runs: what numbers are counted from. */
export function ofRuns(db: Db, runs: string[]): ExecRow[] {
  if (!runs.length) return [];
  return table.list(db, { run: runs }, { order: [["id", "asc"]] });
}

/** Agent nodes of running runs still waiting on a ticket that's done or cancelled, with when it last changed and its
 *  newest event (the flow-moves invariant). */
export function endedTicketExecs(db: Db): { run: string; node: string; ticket: string; status: string; at: number; seq: number }[] {
  return stmt(
    db,
    `SELECT x.run, x.node, t.id AS ticket, t.status, t.updated_at AS at,
            COALESCE((SELECT MAX(e.seq) FROM events e WHERE e.ticket = t.id), 0) AS seq
       FROM wf_execs x JOIN wf_runs r ON r.id = x.run JOIN tickets t ON t.id = json_extract(x.job, '$.ticket')
      WHERE x.status = 'running' AND r.status = 'running' AND t.status IN ('done', 'cancelled')`,
  ).all() as { run: string; node: string; ticket: string; status: string; at: number; seq: number }[];
}

/** What each node run with a ticket cost, from the usage ledger: exec id → dollars. */
export function costs(db: Db, runIds: string[]): Map<number, number> {
  if (!runIds.length) return new Map();
  const rows = stmt(
    db,
    `SELECT x.id, COALESCE(SUM(u.cost_usd), 0) AS usd
       FROM wf_execs x JOIN usage u ON u.ticket = json_extract(x.job, '$.ticket')
      WHERE x.run IN (SELECT value FROM json_each(?))
      GROUP BY x.id`,
  ).all(JSON.stringify(runIds)) as { id: number; usd: number }[];
  return new Map(rows.map((r) => [r.id, r.usd]));
}
