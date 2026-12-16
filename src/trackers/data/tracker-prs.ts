// The `tracker_prs` table (src/trackers/data/migrations/): the issues a pull request names, recorded as it opens, by its
// repo and branch, so its opening and its merge move them.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable } from "../../data/table.ts";

export const PrIssue = Type.Object({ key: Type.String(), closes: Type.Boolean() });
export type PrIssue = Static<typeof PrIssue>;

export const TrackerPrRow = Type.Object({
  repo: Type.String(),
  head: Type.String(),
  tracker: Type.String(),
  issues: Type.Array(PrIssue),
  at: Type.Integer(),
});
export type TrackerPrRow = Static<typeof TrackerPrRow>;

export const table = defineTable({ name: "tracker_prs", row: TrackerPrRow, key: ["repo", "head"], json: ["issues"] });

export const get = (db: Db, repo: string, head: string): TrackerPrRow | undefined => table.get(db, { repo, head });
export const put = (db: Db, row: TrackerPrRow) => table.insert(db, row, { or: "replace" });
