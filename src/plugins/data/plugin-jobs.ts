// The `plugin_jobs` table (src/plugins/data/schema.ts): each plugin job's place in its schedule.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable, type InsertOf, Nullable } from "../../data/table.ts";

export const JobRow = Type.Object({
  plugin: Type.String(),
  job: Type.String(),
  first_seen: Type.Integer(),
  last_due: Nullable(Type.Integer()),
  last_ticket: Nullable(Type.String()),
});
export type JobRow = Static<typeof JobRow>;
export type JobInsert = InsertOf<JobRow, "plugin" | "job" | "first_seen">;

export const table = defineTable({ name: "plugin_jobs", row: JobRow, key: ["plugin", "job"] });

export const get = (db: Db, plugin: string, job: string): JobRow | undefined => table.get(db, { plugin, job });
export const list = (db: Db): JobRow[] =>
  table.list(
    db,
    {},
    {
      order: [
        ["plugin", "asc"],
        ["job", "asc"],
      ],
    },
  );
export const insert = (db: Db, row: JobInsert) => table.insert(db, row);
export const patch = (db: Db, plugin: string, job: string, p: Partial<Pick<JobRow, "last_due" | "last_ticket">>) =>
  table.patch(db, { plugin, job }, p);
