// Queries for src/services/ (the services Radar connects to): when each source was last read, from where it left off,
// and what it found.

import { type Db, stmt } from "../db.ts";

/** When a job last ran (any outcome), or null. */
export function lastJobRunAt(db: Db, job: string): number | null {
  return (stmt(db, "SELECT MAX(at) AS at FROM job_runs WHERE job = ?").get(job) as { at: number | null }).at;
}

/** The note of a job's last successful run (a service source keeps its cursor there, as JSON). */
export function lastOkJobNote(db: Db, job: string): { note: string } | undefined {
  return stmt(db, "SELECT note FROM job_runs WHERE job = ? AND status = 'ok' ORDER BY at DESC LIMIT 1").get(job) as
    | { note: string }
    | undefined;
}

/** How many items a service found since `since` (its service_found events, summed). */
export function serviceFoundSince(db: Db, service: string, since: number): number {
  return (
    stmt(
      db,
      "SELECT COALESCE(SUM(json_extract(payload, '$.found')), 0) AS n FROM events WHERE kind = 'service_found' AND json_extract(payload, '$.service') = ? AND at > ?",
    ).get(service, since) as { n: number }
  ).n;
}

/** The source already ingested from a Google Drive file, if any. */
export function sourceOfDriveFile(db: Db, fileId: string): { id: string } | undefined {
  return stmt(db, "SELECT id FROM sources WHERE json_extract(meta, '$.drive') = ?").get(fileId) as { id: string } | undefined;
}
