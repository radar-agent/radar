// What an invariant is: a rule about Radar's own processes that must never be broken, checked against the event log
// and the tables' current state. The invariants module (src/invariants/) checks its own and every module's
// (INVARIANT_RULES) hourly and in the incident replays; without it nothing checks them, and nothing else changes.

import type { Db } from "../data/db.ts";
import { point } from "../lib/modules.ts";

export type Violation = { invariant: string; at: number; seq: number; what: string };
/** The settings an invariant may need (a pane's grace): the running config's, else the defaults. */
export type InvariantSettings = { tabGraceMs: number; failedTabGraceMs: number };
/** `incident`: the mistake that taught it, or, for a rule guarding something new, what it keeps from happening. */
export type Invariant = { id: string; says: string; incident: string; check(db: Db, since: number, s?: InvariantSettings): Violation[] };

/** Invariants a module adds about its own processes. They hold from when the module came into the database (its first
 *  named migration ran): nothing before it recorded what they check. */
export const INVARIANT_RULES = point<Invariant>("invariants");
