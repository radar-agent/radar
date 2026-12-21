// Queries the pane sweep (src/herdr/panes.ts) and its invariant read: each open pane Radar recorded, with what its
// owner's records say now (its run's row and claim, its job's next finished run). Whether the owner is still live, and
// when the pane is due to close, are decided in src/herdr/panes.ts, not here.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { Nullable } from "../table.ts";
import { HerdrPaneRow } from "../tables/herdr-panes.ts";

export const OpenPane = Type.Object({
  ...HerdrPaneRow.properties,
  /** worker: the run's workers row (null: none, e.g. the launch failed after the split). */
  run_ended_at: Nullable(Type.Integer()),
  run_outcome: Nullable(Type.String()),
  /** worker: the ticket's claim now. */
  ticket_status: Nullable(Type.String()),
  claim_epoch: Nullable(Type.Integer()),
  claimed_by: Nullable(Type.String()),
  /** job: the job's first finished run since the pane opened. */
  job_ended_at: Nullable(Type.Integer()),
  job_status: Nullable(Type.String()),
});
export type OpenPane = Static<typeof OpenPane>;

const JOB_END = `FROM job_runs j WHERE p.kind = 'job' AND j.job = p.job AND j.at >= p.opened_at AND j.status <> 'started' ORDER BY j.at LIMIT 1`;

/** Every pane Radar recorded that isn't closed yet, oldest first, with its owner's records. */
export function openPanes(db: Db): OpenPane[] {
  return stmt(
    db,
    `SELECT p.*, w.ended_at AS run_ended_at, w.outcome AS run_outcome, t.status AS ticket_status, t.claim_epoch AS claim_epoch, t.claimed_by AS claimed_by,
       (SELECT j.at ${JOB_END}) AS job_ended_at, (SELECT j.status ${JOB_END}) AS job_status
     FROM herdr_panes p
     LEFT JOIN workers w ON p.kind = 'worker' AND w.ticket = p.ticket AND w.epoch = p.epoch
     LEFT JOIN tickets t ON p.kind = 'worker' AND t.id = p.ticket
     WHERE p.closed_at IS NULL ORDER BY p.opened_at, p.id`,
  ).all() as OpenPane[];
}
