// The `story_due` table (src/stories/data/migrations/): stories waiting for the writer.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable, Nullable } from "../../data/table.ts";

export const StoryDueRow = Type.Object({
  ticket: Type.String(),
  since: Type.Integer(),
  last: Type.Integer(),
  moment: Nullable(Type.String()),
  tries: Type.Integer(),
  next_at: Type.Integer(),
});
export type StoryDueRow = Static<typeof StoryDueRow>;

export const table = defineTable({ name: "story_due", row: StoryDueRow, key: ["ticket"] });

export const get = (db: Db, ticket: string): StoryDueRow | undefined => table.get(db, { ticket });
export const list = (db: Db): StoryDueRow[] => table.list(db, {}, { order: [["since", "asc"]] });
export const put = (db: Db, row: StoryDueRow) => table.insert(db, row, { or: "replace" });
export const remove = (db: Db, ticket: string): boolean => table.remove(db, { ticket }) > 0;
