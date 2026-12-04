// Queries for the sleep pass's digest (src/learn/sleep.ts): its open flags and its last run.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { Nullable } from "../table.ts";

/** A delta as stored: payload and evidence are left as their JSON text (the digest parses only the payload). */
export const StoredDeltaRow = Type.Object({
  id: Type.Integer(),
  run: Type.String(),
  op: Type.String(),
  target: Nullable(Type.String()),
  payload: Type.String(),
  evidence: Type.String(),
  status: Type.String(),
  created_at: Type.Integer(),
});
export type StoredDeltaRow = Static<typeof StoredDeltaRow>;

/** The newest 100 deltas still waiting on the person. */
export const proposedDeltas = (db: Db): StoredDeltaRow[] =>
  stmt(db, "SELECT * FROM deltas WHERE status = 'proposed' ORDER BY created_at DESC LIMIT 100").all() as StoredDeltaRow[];

export const SleepRunRow = Type.Object({ at: Type.Integer(), status: Type.String(), note: Nullable(Type.String()) });
export type SleepRunRow = Static<typeof SleepRunRow>;

/** The last sleep pass's run, if any. */
export const lastSleepRun = (db: Db): SleepRunRow | undefined =>
  stmt(db, "SELECT at, status, note FROM job_runs WHERE job = 'sleep' ORDER BY at DESC LIMIT 1").get() as SleepRunRow | undefined;
