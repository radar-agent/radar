// The `fit_priors` table (src/fit/data/migrations/): each source's priors on models' abilities and horizons, as last
// fetched. A fetch replaces the source's rows.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../../data/db.ts";
import { defineTable } from "../../data/table.ts";

export const PriorRow = Type.Object({
  source: Type.String(),
  benchmark: Type.String(),
  model: Type.String(),
  kind: Type.String(),
  axis: Type.Union([Type.Literal("ability"), Type.Literal("horizon")]),
  score: Type.Number(),
  mean: Type.Number(),
  weight: Type.Number(),
  flags: Type.Array(Type.String()),
  measured_at: Type.Integer(),
  fetched_at: Type.Integer(),
});
export type PriorRow = Static<typeof PriorRow>;

export const table = defineTable({
  name: "fit_priors",
  row: PriorRow,
  key: ["source", "benchmark", "model", "kind", "axis"],
  json: ["flags"],
});

/** Every prior, in a stable order. */
export const all = (db: Db): PriorRow[] =>
  table.list(
    db,
    {},
    {
      order: [
        ["model", "asc"],
        ["source", "asc"],
        ["benchmark", "asc"],
        ["kind", "asc"],
        ["axis", "asc"],
      ],
    },
  );
export const ofModel = (db: Db, model: string): PriorRow[] => table.list(db, { model }, { order: [["benchmark", "asc"]] });
/** Replaces `source`'s priors with `rows`. */
export function replace(db: Db, source: string, rows: PriorRow[]): void {
  stmt(db, "DELETE FROM fit_priors WHERE source = ?").run(source);
  for (const r of rows) table.insert(db, r, { or: "replace" });
}
