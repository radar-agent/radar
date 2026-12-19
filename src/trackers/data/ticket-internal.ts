// The `ticket_internal` table (src/trackers/data/migrations/): work that has no issue, and why.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable } from "../../data/table.ts";

export const TicketInternalRow = Type.Object({ ticket: Type.String(), why: Type.String(), by: Type.String(), at: Type.Integer() });
export type TicketInternalRow = Static<typeof TicketInternalRow>;

export const table = defineTable({ name: "ticket_internal", row: TicketInternalRow, key: ["ticket"] });

export const get = (db: Db, ticket: string): TicketInternalRow | undefined => table.get(db, { ticket });
export const put = (db: Db, row: TicketInternalRow) => table.insert(db, row, { or: "replace" });
export const remove = (db: Db, ticket: string) => table.remove(db, { ticket }) > 0;
