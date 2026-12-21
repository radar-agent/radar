// Reads shaped for onboarding and `radar doctor` (src/onboarding/).

import { type Db, stmt } from "../db.ts";

/** Claims still in progress whose lease ran out before `now` (the conductor reaps them). */
export const countExpiredClaims = (db: Db, now: number): number =>
  (
    stmt(db, "SELECT COUNT(*) AS n FROM tickets WHERE status = 'in_progress' AND claimed_by IS NOT NULL AND lease_expires_at < ?").get(
      now,
    ) as { n: number }
  ).n;
