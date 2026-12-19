// The `issue_claims` table (src/trackers/data/migrations/): who is filing or linking a ticket's issue now, so the
// conductor and the lead never both file one.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable } from "../../data/table.ts";

export const IssueClaimRow = Type.Object({
  ticket: Type.String(),
  holder: Type.String(),
  pid: Type.Integer(),
  at: Type.Integer(),
  until: Type.Integer(),
});
export type IssueClaimRow = Static<typeof IssueClaimRow>;

export const table = defineTable({ name: "issue_claims", row: IssueClaimRow, key: ["ticket"] });

export const get = (db: Db, ticket: string): IssueClaimRow | undefined => table.get(db, { ticket });
export const put = (db: Db, row: IssueClaimRow) => table.insert(db, row, { or: "replace" });
/** Releases the claim made by this process at `at`, and no one else's. */
export const remove = (db: Db, ticket: string, pid: number, at: number) => table.removeWhere(db, { ticket, pid, at });
