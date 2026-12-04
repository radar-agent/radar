// Reads the outbound check (src/forge/outbound.ts) makes on the event log.

import { type Db, stmt } from "../db.ts";

/** When the outbound check was first recorded as started (`outbound_check_started`), or null if it never was. */
export const outboundCheckStartedAt = (db: Db): number | null =>
  (stmt(db, "SELECT MIN(at) AS at FROM events WHERE kind = 'outbound_check_started'").get() as { at: number | null }).at;
