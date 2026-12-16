// The `fit_facts` table (src/fit/data/migrations/): what each source says a model can take (context, modalities, tool
// calls, price) and its family and release date, as last fetched. A fetch replaces the source's rows.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../../data/db.ts";
import { defineTable } from "../../data/table.ts";

export const FactsRow = Type.Object({
  model: Type.String(),
  source: Type.String(),
  facts: Type.Record(Type.String(), Type.Unknown()),
  fetched_at: Type.Integer(),
});
export type FactsRow = Static<typeof FactsRow>;

export const table = defineTable({ name: "fit_facts", row: FactsRow, key: ["model", "source"], json: ["facts"] });

export const all = (db: Db): FactsRow[] =>
  table.list(
    db,
    {},
    {
      order: [
        ["model", "asc"],
        ["source", "asc"],
      ],
    },
  );
export const ofModel = (db: Db, model: string): FactsRow[] => table.list(db, { model }, { order: [["source", "asc"]] });
/** Replaces `source`'s facts with `rows`. */
export function replace(db: Db, source: string, rows: FactsRow[]): void {
  stmt(db, "DELETE FROM fit_facts WHERE source = ?").run(source);
  for (const r of rows) table.insert(db, r, { or: "replace" });
}
