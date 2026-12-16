// Queries for src/tasks/ beyond tickets and streams: who queued a ticket and whether the person approved it
// (autonomy.ts), proposal decisions (proposals.ts), a repo's risk (risk.ts). Event-log reads by payload.

import { type Db, stmt } from "../db.ts";

/** The last time `id` went to todo (created there, or moved there): by whom, and when. */
export function lastQueued(db: Db, id: string): { actor: string; seq: number; at: number } | undefined {
  return stmt(
    db,
    `SELECT actor, seq, at FROM events WHERE ticket = ? AND ((kind = 'created' AND json_extract(payload, '$.status') = 'todo') OR (kind = 'status' AND json_extract(payload, '$.to') = 'todo'))
     ORDER BY seq DESC LIMIT 1`,
  ).get(id) as { actor: string; seq: number; at: number } | undefined;
}

/** Whether a batch with `id` in it was approved after event `after` by someone other than an agent or the lead. */
export function approvedSince(db: Db, id: string, after: number): boolean {
  return Boolean(
    stmt(
      db,
      "SELECT 1 FROM events WHERE kind = 'batch_approved' AND ticket = ? AND seq > ? AND actor NOT LIKE 'agent:%' AND actor NOT LIKE '% via lead'",
    ).get(id, after),
  );
}

/** Whether `id`'s brief was changed after its last hand-back with an outcome (`outcome`): false when it has none. */
export function briefChangedSinceOutcome(db: Db, id: string): boolean {
  return Boolean(
    stmt(
      db,
      `SELECT 1 FROM events WHERE ticket = ? AND kind = 'updated' AND json_extract(payload, '$.changes.brief') IS NOT NULL
          AND seq > (SELECT MAX(seq) FROM events WHERE ticket = ? AND kind = 'outcome')`,
    ).get(id, id),
  );
}

/** Proposals accepted and rejected since `since` (nulls when there were none). */
export function proposalDecisions(db: Db, since: number): { a: number | null; r: number | null } {
  return stmt(
    db,
    "SELECT SUM(json_extract(payload, '$.accepted') = 1) AS a, SUM(json_extract(payload, '$.accepted') = 0) AS r FROM events WHERE kind = 'proposal_decided' AND at > ?",
  ).get(since) as { a: number | null; r: number | null };
}

/** A repo's own risk, or undefined when there's no such repo. */
export function repoRisk(db: Db, repo: string): string | undefined {
  return (stmt(db, "SELECT risk FROM repos WHERE name = ?").get(repo) as { risk?: string } | undefined)?.risk;
}
