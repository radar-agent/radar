// The `ticket_issues` table (src/trackers/data/migrations/): the tracker issue a ticket's work is for, or why it has none.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable, Nullable } from "../../data/table.ts";

export const TicketIssueRow = Type.Object({
  ticket: Type.String(),
  tracker: Type.String(),
  key: Nullable(Type.String()),
  url: Nullable(Type.String()),
  title: Nullable(Type.String()),
  closes: Type.Integer(),
  exempt: Nullable(Type.String()),
  by: Type.String(),
  at: Type.Integer(),
});
export type TicketIssueRow = Static<typeof TicketIssueRow>;

export const table = defineTable({ name: "ticket_issues", row: TicketIssueRow, key: ["ticket"] });

export const get = (db: Db, ticket: string): TicketIssueRow | undefined => table.get(db, { ticket });
export const put = (db: Db, row: TicketIssueRow) => table.insert(db, row, { or: "replace" });
export const remove = (db: Db, ticket: string) => table.remove(db, { ticket });
/** The tickets for an issue, newest first. */
export const forKey = (db: Db, tracker: string, key: string): TicketIssueRow[] =>
  table.list(db, { tracker, key }, { order: [["at", "desc"]] });
