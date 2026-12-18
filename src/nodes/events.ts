// Event types (docs/plans/workflow-language.md, "Events from outside"): every event a workflow can start or wake on, in
// one envelope with a CloudEvent's fields (id, source, type, subject, time, data), so events from outside Radar need no
// new format later. A module registers the types it records in EVENT_TYPES, each read from kinds in Radar's event log
// (`created` is `radar.ticket.created`) with a schema for its data, so a trigger's filter is checked against the
// fields it reads. Nothing here keeps events: the flows module's inbox does.

import type { TObject } from "typebox";
import type { Db } from "../data/db.ts";
import type { EventRow } from "../data/tables/events.ts";
import { point } from "../lib/modules.ts";

/** One event, as a workflow reads it (`event.data.title`, `event.subject`). */
export type Envelope = {
  /** Unique within its source: a log event's sequence number, a service's own id. */
  id: string;
  /** Where it came from: `radar`, `service:intercom`. */
  source: string;
  type: string;
  /** What it's about: a ticket's id, a PR, a conversation. */
  subject: string;
  /** When it happened (milliseconds). */
  time: number;
  data: Record<string, unknown>;
};

export type EventType = {
  /** `radar.ticket.created`, `service.inbound`: lowercase words and dots. */
  type: string;
  about: string;
  /** Its data's fields, each with a description. */
  data: TObject;
  /** The kinds in Radar's event log it's read from. */
  from: string[];
  /** Builds the event from a log event of one of those kinds; null when this one isn't of the type. */
  map: (db: Db, e: EventRow) => { subject: string; data: Record<string, unknown> } | null;
  /** Its data is someone else's (a customer's words): runs it starts forget it after their retention. */
  sensitive?: boolean;
  /** How long the inbox keeps one, so a wait that starts after it arrived still gets it (`7d` when it doesn't say). */
  ttl?: string;
};

export const EVENT_TYPES = point<EventType>("event-types");

export const EVENT_TYPE_NAME = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;

export const eventTypes = (): EventType[] => [...EVENT_TYPES.list()].sort((a, b) => a.type.localeCompare(b.type));
export const eventType = (type: string): EventType | null => EVENT_TYPES.list().find((t) => t.type === type) ?? null;

/** The fields an envelope has, for checking paths under `event.`. */
export const ENVELOPE_FIELDS = ["id", "source", "type", "subject", "time", "data"];

/** Where a path under `event.` goes wrong for a typed event, or null when it's one of its fields. */
export function eventPathProblem(t: EventType, path: string[]): string | null {
  const [head, field] = path;
  if (head === undefined) return null;
  if (!ENVELOPE_FIELDS.includes(head)) return `event.${head} isn't a field of an event: ${ENVELOPE_FIELDS.join(", ")}`;
  if (head !== "data" || field === undefined) return null;
  const fields = Object.keys(t.data.properties);
  return fields.includes(field) ? null : `${t.type} has no data.${field}: its fields are ${fields.join(", ")}`;
}
