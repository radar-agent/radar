// The `schema_migrations` table: each named migration that has run (src/data/migrations/README.md), core's by its name
// and a module's as `<module>/<name>`. Row contract and CRUD (src/data/table.ts); src/data/db.ts writes it as it migrates.

import { type Static, Type } from "typebox";
import { defineTable } from "../table.ts";

export const SchemaMigrationRow = Type.Object({ name: Type.String(), at: Type.Integer() });
export type SchemaMigrationRow = Static<typeof SchemaMigrationRow>;

export const table = defineTable({ name: "schema_migrations", row: SchemaMigrationRow, key: ["name"] });

export const list = table.list;
