// Queries the checkout pool, repos, trunks and landing (src/pool/) make across tables or shape for themselves.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { OPEN } from "../sql.ts";
import { Nullable } from "../table.ts";

/** The epic directly above a ticket (its parent_of source), with its own `land`. */
export const ParentLand = Type.Object({ id: Type.String(), land: Nullable(Type.String()) });
export type ParentLand = Static<typeof ParentLand>;
export function parentLand(db: Db, id: string): ParentLand | undefined {
  return stmt(
    db,
    "SELECT t.id, t.land FROM relations r JOIN tickets t ON t.id = r.src WHERE r.dst = ? AND r.kind = 'parent_of' LIMIT 1",
  ).get(id) as ParentLand | undefined;
}

/** The ids of a repo's open tickets. */
export function openTicketIdsInRepo(db: Db, repo: string): { id: string }[] {
  return stmt(db, `SELECT id FROM tickets WHERE repo = ? AND ${OPEN}`).all(repo) as { id: string }[];
}

/** Whether Docker went over its budget since `at` (the lead hears once a day). */
export function dockerOverSince(db: Db, at: number): boolean {
  return stmt(db, "SELECT 1 FROM events WHERE kind = 'docker_over' AND at > ?").get(at) !== undefined;
}

/** An ask, as the trunk's rewrite check reads it: `context` as stored (its JSON text). */
export const TrunkAsk = Type.Object({
  status: Type.String(),
  choice: Nullable(Type.Integer()),
  answered_by: Nullable(Type.String()),
  question: Type.String(),
  context: Type.String(),
});
export type TrunkAsk = Static<typeof TrunkAsk>;
export function trunkAsk(db: Db, id: string): TrunkAsk | undefined {
  return stmt(db, "SELECT status, choice, answered_by, question, context FROM asks WHERE id = ?").get(id) as TrunkAsk | undefined;
}

/** Every landing onto a trunk, oldest first: the `landed` events whose payload names it (payload as stored). */
export const LandedEvent = Type.Object({ ticket: Type.String(), payload: Type.String(), at: Type.Integer() });
export type LandedEvent = Static<typeof LandedEvent>;
export function landedOnto(db: Db, trunk: string): LandedEvent[] {
  return stmt(db, "SELECT ticket, payload, at FROM events WHERE kind = 'landed' AND json_extract(payload, '$.onto') = ? ORDER BY seq").all(
    trunk,
  ) as LandedEvent[];
}
