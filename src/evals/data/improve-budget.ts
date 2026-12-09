// The `improve_budget` table (src/evals/data/schema.ts): one row, the limits on what experiments may spend.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { stmt } from "../../data/db.ts";
import { defineTable, Nullable } from "../../data/table.ts";

export const ImproveBudgetRow = Type.Object({
  id: Type.Integer(),
  share: Type.Number(),
  monthly_usd: Nullable(Type.Number()),
  set_by: Type.String(),
  set_at: Type.Integer(),
});
export type ImproveBudgetRow = Static<typeof ImproveBudgetRow>;

export const table = defineTable({ name: "improve_budget", row: ImproveBudgetRow, key: ["id"] });

export const get = (db: Db): ImproveBudgetRow | undefined => table.get(db, { id: 1 });

export const set = (db: Db, r: { share: number; monthlyUsd: number | null; by: string; at: number }) =>
  stmt(
    db,
    `INSERT INTO improve_budget (id, share, monthly_usd, set_by, set_at) VALUES (1,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET share = excluded.share, monthly_usd = excluded.monthly_usd, set_by = excluded.set_by, set_at = excluded.set_at`,
  ).run(r.share, r.monthlyUsd, r.by, r.at);
