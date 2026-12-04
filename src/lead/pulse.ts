// Whether Radar's own session is answering, read from what every harness does rather than from what any one of them
// says. Each harness words a usage limit its own way, and the words change when it updates (2026-12-04: Claude Code
// started pausing an interactive session at a limit with a new line instead of failing the call). What doesn't change:
// a message reaches the session (its prompt hook, or Radar typing into its tab), and a session whose model works then
// calls a tool or ends its turn, both through `radar hook`, which every adapter must wire. A message with neither
// since is a session that stopped answering (src/lead/sessions.ts, `stalled`).

import type { Db } from "../data/db.ts";
import * as cursors from "../data/tables/cursors.ts";

const ASKED = "lead-asked";
const ALIVE = "lead-alive";

/** A message reached Radar's session: the person's (its prompt hook) or Radar's own (typed into its tab). */
export const leadAsked = (db: Db, at: number) => cursors.advance(db, ASKED, at);
/** Radar's session showed its model working: a tool call, or a turn that ended. */
export const leadAlive = (db: Db, at: number) => cursors.advance(db, ALIVE, at);
/** When a message last reached Radar's session, and when it last showed its model working (0: never). */
export const leadPulse = (db: Db): { asked: number; alive: number } => ({
  asked: cursors.get(db, ASKED)?.seq ?? 0,
  alive: cursors.get(db, ALIVE)?.seq ?? 0,
});
