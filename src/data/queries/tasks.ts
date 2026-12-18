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

/** Whether ticket `id`'s branch was pushed (its own push, or its PR's head moved by a push Radar made) after `at`. */
export function pushedSince(db: Db, id: string, at: number): boolean {
  return Boolean(stmt(db, "SELECT 1 FROM events WHERE ticket = ? AND kind IN ('pr_pushed', 'pushed') AND at > ? LIMIT 1").get(id, at));
}

/** The head ticket `id`'s PR was last pushed to (`pr_pushed`) at or after `at`, or null. */
export function pushedTo(db: Db, id: string, at: number): string | null {
  const r = stmt(
    db,
    "SELECT json_extract(payload, '$.to') AS sha FROM events WHERE ticket = ? AND kind = 'pr_pushed' AND at >= ? ORDER BY seq DESC LIMIT 1",
  ).get(id, at) as { sha: string | null } | undefined;
  return r?.sha ?? null;
}

/** The PR head a run of ticket `id` left (its `pr_round` event's `head`), or null when none was recorded. */
export function roundHead(db: Db, id: string, epoch: number): string | null {
  const r = stmt(
    db,
    "SELECT json_extract(payload, '$.head') AS head FROM events WHERE ticket = ? AND kind = 'pr_round' AND json_extract(payload, '$.epoch') = ? ORDER BY seq DESC LIMIT 1",
  ).get(id, epoch) as { head: string | null } | undefined;
  return r?.head ?? null;
}

/** When ticket `id`'s brief was last set: its last change (an `updated` event naming the brief), else its creation. */
export function briefSetAt(db: Db, id: string): number {
  const r = stmt(
    db,
    "SELECT MAX(at) AS at FROM events WHERE ticket = ? AND kind = 'updated' AND json_extract(payload, '$.changes.brief') IS NOT NULL",
  ).get(id) as { at: number | null };
  return r.at ?? (stmt(db, "SELECT created_at FROM tickets WHERE id = ?").get(id) as { created_at: number } | undefined)?.created_at ?? 0;
}

/** The latest proposal of ticket `id` accepted after `at` (its `proposal_decided` event's time), or null. */
export function proposalAcceptedAfter(db: Db, id: string, at: number): number | null {
  const r = stmt(
    db,
    "SELECT MAX(at) AS at FROM events WHERE ticket = ? AND kind = 'proposal_decided' AND json_extract(payload, '$.accepted') AND at > ?",
  ).get(id, at) as { at: number | null };
  return r.at ?? null;
}
