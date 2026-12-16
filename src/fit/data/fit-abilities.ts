// The `fit_abilities` table (src/fit/data/migrations/): what each fit found for each configuration and kind of work.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable, Nullable } from "../../data/table.ts";

export const PriorUsed = Type.Object({ mean: Type.Number(), weight: Type.Number(), sources: Type.Array(Type.String()) });
export type PriorUsed = Static<typeof PriorUsed>;

export const AbilityRow = Type.Object({
  fit: Type.Integer(),
  route: Type.String(),
  kind: Type.String(),
  ability: Type.Number(),
  sd: Type.Number(),
  horizon: Type.Number(),
  horizon_sd: Type.Number(),
  runs: Type.Integer(),
  model_runs: Type.Integer(),
  model: Type.String(),
  prior: Nullable(PriorUsed),
});
export type AbilityRow = Static<typeof AbilityRow>;

export const table = defineTable({ name: "fit_abilities", row: AbilityRow, key: ["fit", "route", "kind"], json: ["prior"] });

export const insert = (db: Db, row: AbilityRow) => table.insert(db, row);
/** What fit `fit` found, by kind then configuration. */
export const ofFit = (db: Db, fit: number): AbilityRow[] =>
  table.list(
    db,
    { fit },
    {
      order: [
        ["kind", "asc"],
        ["route", "asc"],
      ],
    },
  );
