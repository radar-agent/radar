// The `machine_vitals` table. Each machine's latest vitals, updated in place (src/machines/vitals.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.
// Its JSON columns (sample, spark, docker) stay text here: src/machines/vitals.ts reads them tolerantly (a row it can't
// parse reads as no sample, not an error), so it parses them itself.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const MachineVitalsRow = Type.Object({
  machine: Type.String(),
  at: Type.Integer(),
  /** JSON: the latest Vitals sample ('{}' until the first). */
  sample: Type.String(),
  /** JSON: the sparkline's points. */
  spark: Type.String(),
  /** JSON: the Docker check's last reading, or null. */
  docker: Nullable(Type.String()),
});
export type MachineVitalsRow = Static<typeof MachineVitalsRow>;
export type MachineVitalsInsert = InsertOf<MachineVitalsRow, "machine" | "at">;
export type MachineVitalsPatch = Partial<Omit<MachineVitalsRow, "machine">>;

export const table = defineTable({ name: "machine_vitals", row: MachineVitalsRow, key: ["machine"] });

export const get = (db: Db, machine: string): MachineVitalsRow | undefined => table.get(db, { machine });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: MachineVitalsInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, machine: string, p: MachineVitalsPatch): number => table.patch(db, { machine }, p);
export const remove = (db: Db, machine: string): number => table.remove(db, { machine });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** Stores this machine's (`local`) Docker reading, keeping its sample. */
export function upsertLocalDocker(db: Db, at: number, docker: string): void {
  stmt(
    db,
    "INSERT INTO machine_vitals (machine, at, docker) VALUES ('local', ?, ?) ON CONFLICT(machine) DO UPDATE SET docker = excluded.docker",
  ).run(at, docker);
}

/** Stores a machine's latest sample and sparkline in place, keeping its Docker reading. */
export function upsertSample(db: Db, machine: string, at: number, sample: string, spark: string): void {
  stmt(
    db,
    `INSERT INTO machine_vitals (machine, at, sample, spark) VALUES (?, ?, ?, ?)
      ON CONFLICT(machine) DO UPDATE SET at = excluded.at, sample = excluded.sample, spark = excluded.spark`,
  ).run(machine, at, sample, spark);
}
