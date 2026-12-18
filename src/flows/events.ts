// What an event in Radar's log offers a trigger or a wait: its payload, its actor, kind and ticket, and for a ticket's
// event the ticket's labels, repo, title and status.

import type { Db } from "../data/db.ts";
import type { EventRow } from "../data/tables/events.ts";
import * as ticketsTable from "../data/tables/tickets.ts";

export function eventFields(db: Db, e: EventRow): Record<string, unknown> {
  const t = e.ticket ? ticketsTable.get(db, e.ticket) : undefined;
  return {
    ...e.payload,
    kind: e.kind,
    seq: e.seq,
    at: e.at,
    actor: e.actor,
    ticket: e.ticket ?? "",
    ...(t ? { labels: t.labels, repo: t.repo ?? "", title: e.payload.title ?? t.title, status: t.status } : {}),
  };
}
