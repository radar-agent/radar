// The `module_migrations` table: how far each module's own migrations have run (src/data/schema.ts, MODULE_SCHEMA).
// Row contract and CRUD (src/data/table.ts); src/data/db.ts writes it as it migrates.

import { type Static, Type } from "typebox";
import { defineTable } from "../table.ts";

export const ModuleMigrationRow = Type.Object({ module: Type.String(), version: Type.Integer() });
export type ModuleMigrationRow = Static<typeof ModuleMigrationRow>;

export const table = defineTable({ name: "module_migrations", row: ModuleMigrationRow, key: ["module"] });

export const list = table.list;
