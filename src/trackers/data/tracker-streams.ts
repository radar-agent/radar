// The `tracker_streams` table (src/trackers/data/migrations/): where new issues for a stream's work go, over its repo's
// setting: a project, a milestone of it, and labels beside the repo's.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable, Nullable } from "../../data/table.ts";

export const TrackerStreamRow = Type.Object({
  stream: Type.String(),
  project: Nullable(Type.String()),
  milestone: Nullable(Type.String()),
  labels: Type.Array(Type.String()),
  by: Type.String(),
  at: Type.Integer(),
});
export type TrackerStreamRow = Static<typeof TrackerStreamRow>;

export const table = defineTable({ name: "tracker_streams", row: TrackerStreamRow, key: ["stream"], json: ["labels"] });

export const get = (db: Db, stream: string): TrackerStreamRow | undefined => table.get(db, { stream });
export const list = (db: Db): TrackerStreamRow[] => table.list(db, {}, { order: [["stream", "asc"]] });
export const put = (db: Db, row: TrackerStreamRow) => table.insert(db, row, { or: "replace" });
export const remove = (db: Db, stream: string) => table.remove(db, { stream }) > 0;
