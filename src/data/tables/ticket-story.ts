// The `ticket_story` table. A ticket's description for people, one row per section (src/tasks/story.ts).
// Row contract and CRUD (src/data/table.ts).

import { type Static, Type } from "typebox";
import type { Db } from "../db.ts";
import { defineTable } from "../table.ts";

export const TicketStoryRow = Type.Object({
  ticket: Type.String(),
  section: Type.String(),
  body: Type.String(),
  by: Type.String(),
  at: Type.Integer(),
});
export type TicketStoryRow = Static<typeof TicketStoryRow>;

export const table = defineTable({ name: "ticket_story", row: TicketStoryRow, key: ["ticket", "section"], prose: ["body"] });

/** A ticket's sections, in no particular order. */
export const ofTicket = (db: Db, ticket: string): TicketStoryRow[] => table.list(db, { ticket });
export const upsert = (db: Db, row: TicketStoryRow) => table.insert(db, row, { or: "replace" });
export const remove = (db: Db, ticket: string, section: string): number => table.remove(db, { ticket, section });
