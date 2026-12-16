// The `tracker_repos` table (src/trackers/data/migrations/): which tracker a repo's team uses, where new issues go, and
// whether its PRs must name one.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable, Nullable } from "../../data/table.ts";

export const TrackerRepoRow = Type.Object({
  repo: Type.String(),
  tracker: Type.String(),
  team: Nullable(Type.String()),
  project: Nullable(Type.String()),
  milestone: Nullable(Type.String()),
  required: Type.Integer(),
  by: Type.String(),
  at: Type.Integer(),
});
export type TrackerRepoRow = Static<typeof TrackerRepoRow>;

export const table = defineTable({ name: "tracker_repos", row: TrackerRepoRow, key: ["repo"] });

export const get = (db: Db, repo: string): TrackerRepoRow | undefined => table.get(db, { repo });
export const list = (db: Db): TrackerRepoRow[] => table.list(db, {}, { order: [["repo", "asc"]] });
export const put = (db: Db, row: TrackerRepoRow) => table.insert(db, row, { or: "replace" });
export const remove = (db: Db, repo: string) => table.remove(db, { repo });
