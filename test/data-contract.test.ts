// The table contracts (src/data/tables/<table>.ts, or a module's src/<module>/data/<table>.ts) against the live schema:
// after every migration, core's and each module's, each table has a
// module, and each module's TypeBox row schema names exactly the table's columns, NULL where the column may be NULL,
// with the column's type (a JSON column holds what it parses to, so only its nullability is checked).

import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openDb } from "../src/data/db.ts";

type Col = { name: string; type: string; notnull: number; pk: number };
type Schema = { type?: string; const?: unknown; anyOf?: Schema[] };

/** The JSON types a schema admits, unions flattened (a union of literals is its literals' type). */
const types = (s: Schema): string[] =>
  s.anyOf
    ? s.anyOf.flatMap(types)
    : s.type
      ? [s.type]
      : s.const === null
        ? ["null"]
        : s.const !== undefined
          ? [typeof s.const]
          : ["unknown"];

const db = openDb(":memory:");
const tables = (db.prepare("PRAGMA table_list").all() as { name: string; type: string; schema: string }[])
  .filter((t) => t.schema === "main" && (t.type === "table" || t.type === "virtual") && !t.name.startsWith("sqlite_"))
  .map((t) => t.name)
  .sort();

const SRC = join(import.meta.dirname, "..", "src");
/** A table's adapter: core's in src/data/tables/, a module's in its own data/ folder. */
const fileOf = (table: string) => {
  const file = `${table.replaceAll("_", "-")}.ts`;
  const core = join(SRC, "data", "tables", file);
  if (existsSync(core)) return core;
  const mod = readdirSync(SRC).find((d) => existsSync(join(SRC, d, "data", file)));
  return mod ? join(SRC, mod, "data", file) : core;
};

test("data contract: every table has an adapter module", () => {
  assert.ok(tables.length > 40, `found ${tables.length} tables`);
  assert.deepEqual(
    tables.filter((t) => !existsSync(fileOf(t))),
    [],
  );
});

for (const name of tables)
  test(`data contract: ${name}`, async () => {
    const mod = (await import(fileOf(name))) as {
      table: { name: string; columns: string[]; key: readonly string[]; json: string[]; row: { properties: Record<string, Schema> } };
    };
    const t = mod.table;
    assert.equal(t.name, name);
    const cols = db.prepare(`PRAGMA table_info(${name})`).all() as Col[];
    assert.deepEqual([...t.columns].sort(), cols.map((c) => c.name).sort(), `${name}: schema keys vs columns`);
    const pk = cols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk);
    assert.deepEqual(
      [...t.key],
      pk.map((c) => c.name),
      `${name}: key`,
    );
    for (const c of cols) {
      const ts = types(t.row.properties[c.name] as Schema);
      const nullable = ts.includes("null");
      assert.equal(nullable, !c.notnull && !c.pk, `${name}.${c.name}: nullable`);
      if (t.json.includes(c.name)) continue;
      const want = c.type === "INTEGER" ? "integer" : c.type === "REAL" ? "number" : "string";
      assert.deepEqual([...new Set(ts.filter((x) => x !== "null"))], [want], `${name}.${c.name}: ${c.type || "untyped"} is ${want}`);
    }
  });
