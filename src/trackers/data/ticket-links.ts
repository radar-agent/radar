// The `ticket_links` table (src/trackers/data/migrations/): the records other services hold that a ticket's work is
// for, part of, or reads (docs/plans/linked-work.md).

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable, Nullable } from "../../data/table.ts";

export const KINDS = ["conversation", "case", "work-item", "change", "release"] as const;
export type Kind = (typeof KINDS)[number];
export const ROLES = ["finishes", "part-of", "context"] as const;
export type Role = (typeof ROLES)[number];

export const TicketLinkRow = Type.Object({
  ticket: Type.String(),
  service: Type.String(),
  key: Type.String(),
  kind: Type.Union([
    Type.Literal("conversation"),
    Type.Literal("case"),
    Type.Literal("work-item"),
    Type.Literal("change"),
    Type.Literal("release"),
  ]),
  role: Type.Union([Type.Literal("finishes"), Type.Literal("part-of"), Type.Literal("context")]),
  url: Nullable(Type.String()),
  title: Nullable(Type.String()),
  filed: Type.Integer(),
  snapshot: Nullable(Type.String()),
  read_at: Nullable(Type.Integer()),
  /** An issue Radar filed: its description as the tracker read it back after Radar last wrote it. */
  described: Nullable(Type.String()),
  /** 1: a person edited the description Radar wrote, so Radar leaves it to them. */
  kept: Type.Integer(),
  /** An issue Radar filed: its project and milestone as the tracker read them back after Radar last set them, as JSON
   *  (src/trackers/place.ts). */
  placed: Nullable(Type.String()),
  by: Type.String(),
  at: Type.Integer(),
});
export type TicketLinkRow = Static<typeof TicketLinkRow>;

export const table = defineTable({ name: "ticket_links", row: TicketLinkRow, key: ["ticket", "service", "key"] });

export const get = (db: Db, ticket: string, service: string, key: string): TicketLinkRow | undefined =>
  table.get(db, { ticket, service, key });
/** A ticket's links, oldest first. */
export const ofTicket = (db: Db, ticket: string): TicketLinkRow[] => table.list(db, { ticket }, { order: [["at", "asc"]] });
/** The tickets linked to a record, newest first. */
export const ofRecord = (db: Db, service: string, key: string): TicketLinkRow[] =>
  table.list(db, { service, key }, { order: [["at", "desc"]] });
export const put = (db: Db, row: TicketLinkRow) => table.insert(db, row, { or: "replace" });
export const patch = (db: Db, k: Pick<TicketLinkRow, "ticket" | "service" | "key">, p: Partial<TicketLinkRow>) => table.patch(db, k, p);
export const remove = (db: Db, ticket: string, service: string, key: string) => table.remove(db, { ticket, service, key });
export const removeAll = (db: Db, ticket: string) => table.removeWhere(db, { ticket });
