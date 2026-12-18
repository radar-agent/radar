// The events a workflow starts or wakes on. A typed one (`radar.ticket.created`, in EVENT_TYPES) is read from the inbox:
// each pass reads Radar's new log events into it as their types, once each, kept until their type's time to live, so a
// wait that starts after its event arrived still gets it. A name with no dot is a kind in Radar's log (`created`), read
// from the log as it is, its payload's fields flat (`event.labels`); typed events have the envelope (`event.data.labels`).

import type { Db } from "../data/db.ts";
import type { EventRow } from "../data/tables/events.ts";
import * as ticketsTable from "../data/tables/tickets.ts";
import { parseExpr, pathsOf, templatePaths } from "../lib/expr.ts";
import { nowMs } from "../lib/time.ts";
import type { Node, Problem } from "../lib/workflow-doc.ts";
import { durationMs } from "../nodes/check.ts";
import { type Envelope, EVENT_TYPE_NAME, eventPathProblem, eventType, eventTypes } from "../nodes/events.ts";
import * as cursors from "./data/wf-cursors.ts";
import * as inbox from "./data/wf-inbox.ts";
import * as triggerData from "./data/wf-triggers.ts";

/** How long the inbox keeps an event whose type doesn't say. */
export const DEFAULT_TTL = "7d";
const BATCH = 500;

/** A log event's fields, flat: its payload, its actor, kind and ticket, and for a ticket's event the ticket's labels,
 *  repo, title and status. */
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

/** Reads Radar's new log events into the inbox as their types, and forgets the expired. The first read starts now:
 *  nothing from before is taken in. Returns how many it took in. */
export function syncInbox(db: Db, now = nowMs()): number {
  const types = eventTypes();
  const kinds = [...new Set(types.flatMap((t) => t.from))];
  const last = inbox.logLast(db);
  let seq = cursors.get(db, "log");
  if (seq === null) {
    cursors.set(db, "log", last);
    return 0;
  }
  let n = 0;
  for (;;) {
    const rows = inbox.logAfter(db, kinds, seq, BATCH);
    for (const e of rows) {
      seq = e.seq;
      for (const t of types) {
        if (!t.from.includes(e.kind)) continue;
        const m = t.map(db, e);
        if (!m) continue;
        const ttl = durationMs(t.ttl ?? DEFAULT_TTL) ?? 7 * 86_400_000;
        if (
          inbox.insert(db, {
            source: "radar",
            id: `${e.seq}:${t.type}`,
            type: t.type,
            subject: m.subject,
            ticket: e.ticket,
            time: e.at,
            data: m.data,
            expires_at: e.at + ttl,
          })
        )
          n++;
      }
    }
    if (rows.length < BATCH) break;
  }
  cursors.set(db, "log", Math.max(seq, last));
  inbox.expire(db, now);
  return n;
}

/** One event that arrived: where reading after it starts, a key that names it, its ticket, and what a node reads. */
export type Arrived = { at: number; key: string; ticket: string | null; event: Record<string, unknown> };

const typed = (name: string) => name.includes(".");

/** Where reading `name` starts for events from now on. */
export function cursorNow(db: Db, name: string): number {
  if (!typed(name)) return triggerData.lastSeq(db);
  syncInbox(db);
  return inbox.lastSeq(db);
}

/** Where reading `name` starts for events from `time` on: a wait reads from its run's start, so an event that came
 *  before the wait did is still its. */
export function cursorFrom(db: Db, name: string, time: number): number {
  if (!typed(name)) return triggerData.seqBefore(db, time);
  syncInbox(db);
  return inbox.seqBefore(db, name, time);
}

/** Events of `name` after `cursor`, oldest first. */
export function arrivedAfter(db: Db, name: string, cursor: number): Arrived[] {
  if (!typed(name))
    return triggerData
      .eventsAfter(db, name, cursor)
      .map((e) => ({ at: e.seq, key: `log/${e.seq}`, ticket: e.ticket, event: eventFields(db, e) }));
  syncInbox(db);
  return inbox.after(db, name, cursor).map((r) => {
    const env: Envelope = { id: r.id, source: r.source, type: r.type, subject: r.subject, time: r.time, data: r.data };
    return { at: r.seq, key: `${r.source}/${r.id}`, ticket: r.ticket, event: env };
  });
}

/** The key of an event a node read (its `event` output), to keep a run from waking on one event twice. */
export const keyOf = (e: unknown): string | null => {
  if (!e || typeof e !== "object") return null;
  const v = e as Record<string, unknown>;
  if (typeof v.source === "string" && typeof v.id === "string") return `${v.source}/${v.id}`;
  return typeof v.seq === "number" ? `log/${v.seq}` : null;
};

/** What's wrong with the event a trigger or a wait names, and with the paths its `where` and templates read. */
export function eventProblems(n: Node, fields: string[]): Problem[] {
  const name = n.params?.event;
  if (typeof name !== "string" || !typed(name)) return [];
  if (!EVENT_TYPE_NAME.test(name))
    return [
      { path: "params.event", code: "event", message: `${name} isn't an event type's name (lowercase words and dots)`, level: "error" },
    ];
  const t = eventType(name);
  if (!t) {
    const near = eventTypes()
      .map((x) => x.type)
      .filter((x) => x.split(".")[0] === name.split(".")[0]);
    return [
      {
        path: "params.event",
        code: "event",
        message: `there's no event type ${name}`,
        level: "error",
        fix: near.length ? `one of ${near.join(", ")}; radar flow events lists them` : "radar flow events lists them",
      },
    ];
  }
  const out: Problem[] = [];
  for (const f of fields) {
    const v = n.params?.[f];
    if (typeof v !== "string") continue;
    let paths: string[][];
    try {
      paths = f === "where" ? pathsOf(parseExpr(v)) : templatePaths(v);
    } catch {
      continue;
    }
    for (const p of paths) {
      if (p[0] !== "event") continue;
      const bad = eventPathProblem(t, p.slice(1));
      if (bad) out.push({ path: `params.${f}`, code: "event-field", message: bad, level: "error" });
    }
  }
  return out;
}
