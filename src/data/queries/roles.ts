// Queries for src/roles/edit.ts: open tickets on a role, and role changes in the event log (payloads as stored).

import { type Db, stmt } from "../db.ts";

/** Up to five open tickets on `role`, as ids. */
export function openTicketsOnRole(db: Db, role: string): string[] {
  return (
    stmt(db, "SELECT id FROM tickets WHERE role = ? AND status NOT IN ('done', 'cancelled') LIMIT 5").all(role) as { id: string }[]
  ).map((r) => r.id);
}

/** Every role change, newest first; payload is the stored JSON text. */
export function roleChanges(db: Db): { seq: number; at: number; actor: string; payload: string }[] {
  return stmt(db, "SELECT seq, at, actor, payload FROM events WHERE kind = 'role_changed' ORDER BY seq DESC").all() as {
    seq: number;
    at: number;
    actor: string;
    payload: string;
  }[];
}

/** Role change #seq's payload text, or undefined when there's no such change. */
export function roleChange(db: Db, seq: number): { payload: string } | undefined {
  return stmt(db, "SELECT payload FROM events WHERE seq = ? AND kind = 'role_changed'").get(seq) as { payload: string } | undefined;
}
