// The `issue_links` table (src/trackers/data/migrations/): relations already mirrored into a tracker, so each is made once.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable } from "../../data/table.ts";

export const IssueLinkRow = Type.Object({
  tracker: Type.String(),
  a: Type.String(),
  kind: Type.Union([Type.Literal("blocks"), Type.Literal("parent"), Type.Literal("related")]),
  b: Type.String(),
  at: Type.Integer(),
});
export type IssueLinkRow = Static<typeof IssueLinkRow>;

export const table = defineTable({ name: "issue_links", row: IssueLinkRow, key: ["tracker", "a", "kind", "b"] });

export const exists = (db: Db, k: Omit<IssueLinkRow, "at">): boolean => table.exists(db, k);
export const insert = (db: Db, row: IssueLinkRow) => table.insert(db, row, { or: "ignore" });
export const remove = (db: Db, k: Omit<IssueLinkRow, "at">): boolean => table.remove(db, k) > 0;
