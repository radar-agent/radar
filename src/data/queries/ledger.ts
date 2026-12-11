// The usage ledger's reads (src/usage/ledger.ts, src/usage/lead.ts): what a run is tagged with, Radar's sections at each
// compile, which of a session's requests are already recorded, and the conversations Radar started. Its writes are the
// tables' own inserts (src/data/tables/requests.ts, tool-runs.ts, run-context.ts).

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { Nullable } from "../table.ts";

/** The ticket fields a run's tags come from, labels parsed. */
export const TagTicket = Type.Object({
  id: Type.String(),
  title: Type.String(),
  labels: Type.Array(Type.String()),
  base: Nullable(Type.String()),
  repo: Nullable(Type.String()),
  stream: Nullable(Type.String()),
  role: Nullable(Type.String()),
  stage: Nullable(Type.String()),
});
export type TagTicket = Static<typeof TagTicket>;

export function tagTicket(db: Db, id: string): TagTicket | undefined {
  const t = stmt(db, "SELECT id, title, labels, base, repo, stream, role, stage FROM tickets WHERE id = ?").get(id) as
    | (Omit<TagTicket, "labels"> & { labels: string })
    | undefined;
  return t ? { ...t, labels: JSON.parse(t.labels || "[]") as string[] } : undefined;
}

export const RunPlace = Type.Object({
  route: Nullable(Type.String()),
  machine: Nullable(Type.String()),
  role: Nullable(Type.String()),
  stage: Nullable(Type.String()),
  workflow: Nullable(Type.String()),
});
export type RunPlace = Static<typeof RunPlace>;

/** The configuration and machine a run of `ticket` under `epoch` started on, and the role, stage and workflow it ran as
 *  (its workers row). */
export function runPlace(db: Db, ticket: string, epoch: number): RunPlace | undefined {
  return stmt(db, "SELECT route, machine, role, stage, workflow FROM workers WHERE ticket = ? AND epoch = ?").get(ticket, epoch) as
    | RunPlace
    | undefined;
}

/** The epic a ticket is under (its first parent), or undefined. */
export function epicOf(db: Db, id: string): string | undefined {
  return (stmt(db, "SELECT src FROM relations WHERE dst = ? AND kind = 'parent_of' LIMIT 1").get(id) as { src: string } | undefined)?.src;
}

/** The PR a ticket works (the latest updated), or undefined. */
export function prOfTicket(db: Db, id: string): string | undefined {
  return (stmt(db, "SELECT key FROM prs WHERE ticket = ? ORDER BY updated_at DESC LIMIT 1").get(id) as { key: string } | undefined)?.key;
}

export const ContextSection = Type.Object({ at: Type.Number(), section: Type.String(), tokens: Type.Number() });
export type ContextSection = Static<typeof ContextSection>;

/** A run's starting-context sections at every compile, oldest first. */
export function runContextSections(db: Db, ticket: string, epoch: number | null, role: string | null): ContextSection[] {
  return stmt(db, "SELECT at, section, tokens FROM run_context WHERE ticket = ? AND epoch IS ? AND role IS ? ORDER BY at").all(
    ticket,
    epoch,
    role,
  ) as ContextSection[];
}

/** Radar's own session's starting-context sections at every compile, oldest first. */
export function sessionContextSections(db: Db, session: string): ContextSection[] {
  return stmt(db, "SELECT at, section, tokens FROM run_context WHERE session = ? ORDER BY at").all(session) as ContextSection[];
}

export const RequestStart = Type.Object({ seq: Type.Number(), parent_tool: Nullable(Type.String()), at: Type.Number() });
export type RequestStart = Static<typeof RequestStart>;

/** The requests a session already has in the ledger: each one's number, thread and start. */
export function sessionRequestStarts(db: Db, session: string): RequestStart[] {
  return stmt(db, "SELECT seq, parent_tool, at FROM requests WHERE session = ?").all(session) as RequestStart[];
}

/** The highest request number a session has in the ledger, or null. */
export function lastRequestSeq(db: Db, session: string): number | null {
  return (stmt(db, "SELECT MAX(seq) AS s FROM requests WHERE session = ?").get(session) as { s: number | null }).s;
}

/** The notes `radar lead` left as each of Radar's conversations started (job 'lead-session'), oldest first, as written. */
export function leadSessionNotes(db: Db, since: number): string[] {
  return (stmt(db, "SELECT note FROM job_runs WHERE job = 'lead-session' AND at >= ? ORDER BY at").all(since) as { note: string }[]).map(
    (r) => r.note,
  );
}

export const RunTotals = Type.Object({
  id: Type.Integer(),
  at: Type.Integer(),
  harness: Type.String(),
  role: Type.String(),
  ticket: Nullable(Type.String()),
  model: Nullable(Type.String()),
  input: Type.Integer(),
  output: Type.Integer(),
  cache_read: Type.Integer(),
  cache_write: Type.Integer(),
  ms: Nullable(Type.Integer()),
  config: Nullable(Type.String()),
  effort: Nullable(Type.String()),
  session: Nullable(Type.String()),
});
export type RunTotals = Static<typeof RunTotals>;

/** Runs with tokens whose `usage` row has nothing in the ledger: no request of its session, and no summary row of it. */
export function usageWithoutLedger(db: Db): RunTotals[] {
  return stmt(
    db,
    `SELECT u.id, u.at, u.harness, u.role, u.ticket, u.model, u.input, u.output, u.cache_read, u.cache_write, u.ms, u.config, u.effort, u.session
     FROM usage u
     WHERE u.input + u.output + u.cache_read + u.cache_write > 0
       AND NOT EXISTS (SELECT 1 FROM requests r WHERE r.usage_id = u.id)
       AND (u.session IS NULL OR NOT EXISTS (SELECT 1 FROM requests r WHERE r.session = u.session))
     ORDER BY u.id`,
  ).all() as RunTotals[];
}

/** The claim of `ticket` a run ending at `at` belonged to: the last worker started on it by then, or undefined. */
export function claimEpochAt(db: Db, ticket: string, at: number): number | undefined {
  return (
    stmt(db, "SELECT epoch FROM workers WHERE ticket = ? AND started_at <= ? ORDER BY started_at DESC LIMIT 1").get(ticket, at) as
      | { epoch: number }
      | undefined
  )?.epoch;
}

export const LeadSpan = Type.Object({ session: Type.String(), harness: Type.String(), first: Type.Number(), last: Type.Number() });
export type LeadSpan = Static<typeof LeadSpan>;

/** Radar's sessions in the ledger with no configuration on some row: each one's harness and first and last request. */
export function leadSessionsWithoutRoute(db: Db): LeadSpan[] {
  return stmt(
    db,
    `SELECT session, MAX(harness) AS harness, MIN(at) AS first, MAX(at) AS last FROM requests
     WHERE kind = 'lead' AND session IN (SELECT DISTINCT session FROM requests WHERE kind = 'lead' AND config IS NULL)
     GROUP BY session`,
  ).all() as LeadSpan[];
}

/** Every one of Radar's sessions in the ledger: its first and last request, oldest first. */
export function leadSpans(db: Db): LeadSpan[] {
  return stmt(
    db,
    "SELECT session, MAX(harness) AS harness, MIN(at) AS first, MAX(at) AS last FROM requests WHERE kind = 'lead' GROUP BY session ORDER BY first",
  ).all() as LeadSpan[];
}

/** Stamps a session's rows that have no configuration with the one it ran on (Radar's sessions, from their notes or a
 *  switch away from them). Rows that have one keep it. */
export function setSessionRoute(
  db: Db,
  session: string,
  r: { config: string; connection: string; model: string | null; effort: string | null },
): number {
  let n = 0;
  for (const t of ["requests", "tool_runs", "run_context"]) {
    const model = t === "requests" ? "" : ", model = COALESCE(model, ?)";
    const args: (string | null)[] = [r.config, r.connection, r.effort, ...(t === "requests" ? [] : [r.model]), session];
    n += Number(
      stmt(db, `UPDATE ${t} SET config = ?, connection = ?, effort = COALESCE(effort, ?)${model} WHERE session = ? AND config IS NULL`).run(
        ...args,
      ).changes,
    );
  }
  return n;
}

/** Where the ledger starts covering each source: the first run's start (its `usage` row's end less its time) and the
 *  first note of one of Radar's sessions. Null where there's none. */
export function ledgerSources(db: Db): { runs: number | null; lead: number | null } {
  const runs = (stmt(db, "SELECT MIN(at - COALESCE(ms, 0)) AS t FROM usage").get() as { t: number | null }).t;
  const lead = (stmt(db, "SELECT MIN(at) AS t FROM job_runs WHERE job = 'lead-session'").get() as { t: number | null }).t;
  return { runs, lead };
}

/** The lead's switches between configurations (`lead_switched`), oldest first, payloads as written. */
export function leadSwitches(db: Db, since = 0): { seq: number; at: number; payload: string }[] {
  return stmt(db, "SELECT seq, at, payload FROM events WHERE kind = 'lead_switched' AND at >= ? ORDER BY seq").all(since) as {
    seq: number;
    at: number;
    payload: string;
  }[];
}

/** The notes of Radar's sessions with when each was written, oldest first. */
export function leadSessionNotesAt(db: Db, since = 0): { at: number; note: string }[] {
  return stmt(db, "SELECT at, note FROM job_runs WHERE job = 'lead-session' AND at >= ? ORDER BY at").all(since) as {
    at: number;
    note: string;
  }[];
}
