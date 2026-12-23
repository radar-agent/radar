// The `ticket_places` table (src/trackers/data/migrations/): where a ticket's issue sits, set for that ticket alone,
// over what its parent, stream, source and repo say (src/trackers/place.ts).

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable, Nullable } from "../../data/table.ts";

export const TicketPlaceRow = Type.Object({
  ticket: Type.String(),
  team: Nullable(Type.String()),
  project: Nullable(Type.String()),
  milestone: Nullable(Type.String()),
  labels: Type.Array(Type.String()),
  by: Type.String(),
  at: Type.Integer(),
});
export type TicketPlaceRow = Static<typeof TicketPlaceRow>;

export const table = defineTable({ name: "ticket_places", row: TicketPlaceRow, key: ["ticket"], json: ["labels"] });

export const get = (db: Db, ticket: string): TicketPlaceRow | undefined => table.get(db, { ticket });
export const put = (db: Db, row: TicketPlaceRow) => table.insert(db, row, { or: "replace" });
export const remove = (db: Db, ticket: string) => table.remove(db, { ticket }) > 0;
