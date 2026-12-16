// The event log as the evals module's invariants read it: its own kinds, in order, payloads parsed.

import type { Db } from "../../data/db.ts";
import { stmt } from "../../data/db.ts";

export type EvalEvent = { seq: number; at: number; actor: string; kind: string; p: Record<string, unknown> };

/** Every event of these kinds, oldest first. */
export const eventsOf = (db: Db, kinds: string[]): EvalEvent[] =>
  (
    stmt(db, `SELECT seq, at, actor, kind, payload FROM events WHERE kind IN (${kinds.map(() => "?").join(",")}) ORDER BY seq`).all(
      ...kinds,
    ) as { seq: number; at: number; actor: string; kind: string; payload: string }[]
  ).map((r) => ({ seq: r.seq, at: r.at, actor: r.actor, kind: r.kind, p: JSON.parse(r.payload) as Record<string, unknown> }));

/** The runs Radar started on an experiment's challenger: each `route_advised` event the evals advisor tagged, since
 *  `since`, with the configuration the run actually got. */
export const challengerStarts = (db: Db, since: number) =>
  stmt(
    db,
    `SELECT ticket, at, json_extract(payload, '$.tag.experiment') AS experiment, json_extract(payload, '$.route') AS route
       FROM events WHERE kind = 'route_advised' AND json_extract(payload, '$.tag.arm') = 'challenger' AND at >= ? ORDER BY seq`,
  ).all(since) as { ticket: string; at: number; experiment: string; route: string }[];

/** The newest tuning Radar filed for a role (`tuning_filed`): its ticket and when. */
export const lastTuning = (db: Db, role: string) =>
  stmt(
    db,
    `SELECT ticket, at FROM events WHERE kind = 'tuning_filed' AND json_extract(payload, '$.role') = ? ORDER BY seq DESC LIMIT 1`,
  ).get(role) as { ticket: string; at: number } | undefined;

/** The runs Radar started as a stage experiment's challenger role: each `role_advised` event the evals advisor tagged
 *  (for one experiment, or any with null), since `since`, with the role the run got. */
export const roleAdvisedStarts = (db: Db, experiment: string | null, since: number) =>
  stmt(
    db,
    `SELECT ticket, at, json_extract(payload, '$.tag.experiment') AS experiment, json_extract(payload, '$.role') AS role
       FROM events WHERE kind = 'role_advised' AND json_extract(payload, '$.tag.arm') = 'challenger' AND at >= ?
        AND (? IS NULL OR json_extract(payload, '$.tag.experiment') = ?) ORDER BY seq`,
  ).all(since, experiment, experiment) as { ticket: string; at: number; experiment: string; role: string }[];

/** The newest report that experiments went past the exploration budget on a connection (`exploration_over_budget`). */
export const lastOverrun = (db: Db, account: string) =>
  stmt(
    db,
    `SELECT at FROM events WHERE kind = 'exploration_over_budget' AND json_extract(payload, '$.account') = ? ORDER BY seq DESC LIMIT 1`,
  ).get(account) as { at: number } | undefined;
