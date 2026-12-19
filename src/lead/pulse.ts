// Whether Radar's own session is answering, read from what every harness does rather than from its wording: a message
// reaches the session (its prompt hook, or Radar typing into its tab), and a working model then calls a tool or ends
// its turn, both through `radar hook`. A message with neither since is a session that stopped answering
// (src/lead/sessions.ts, `stalled`). A turn that ended after the last message and the last tool call is a session at
// rest, which is when it may be switched to another configuration (`atRest`).

import type { Db } from "../data/db.ts";
import * as cursors from "../data/tables/cursors.ts";

const ASKED = "lead-asked";
const ALIVE = "lead-alive";
const DONE = "lead-done";

/** A message reached Radar's session: the person's (its prompt hook) or Radar's own (typed into its tab). */
export const leadAsked = (db: Db, at: number) => cursors.advance(db, ASKED, at);
/** Radar's session showed its model working: a tool call, or a turn that ended. */
export const leadAlive = (db: Db, at: number) => cursors.advance(db, ALIVE, at);
/** When a message last reached Radar's session, and when it last showed its model working (0: never). */
export const leadPulse = (db: Db): { asked: number; alive: number } => ({
  asked: cursors.get(db, ASKED)?.seq ?? 0,
  alive: cursors.get(db, ALIVE)?.seq ?? 0,
});
/** Radar's session ended a turn, or its harness said it's idle (a beat while it waits for a message). */
export const leadDone = (db: Db, at: number) => cursors.advance(db, DONE, at);
/** When Radar's session last ended a turn or said it's idle (0: never). */
export const leadDoneAt = (db: Db): number => cursors.get(db, DONE)?.seq ?? 0;

/** Since when Radar's session has been at rest by its hooks: its last turn ended after the last message reached it and
 *  after its last tool call. Null while it works, and when no turn has ended since `after`. */
export function leadRestingSince(db: Db, after = 0): number | null {
  const { asked, alive } = leadPulse(db);
  const done = leadDoneAt(db);
  return done > 0 && done >= after && done >= asked && done >= alive ? done : null;
}
