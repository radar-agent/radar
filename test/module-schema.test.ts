// A module's own tables (MODULE_SCHEMA): its migrations run once each, in order, after core's; a new one runs on a
// database that has the old ones; taking the module out leaves its tables alone.

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { MODULES } from "../src/cli/modules.ts";
import { MODULE_SCHEMA, openDb, schemaDrift } from "../src/data/db.ts";
import { loadModules } from "../src/lib/modules.ts";

afterEach(() => {
  loadModules(MODULES);
});

const withSchema = (steps: string[]) =>
  loadModules([...MODULES, { id: "notes-extra", doc: "a test module with tables", register: () => MODULE_SCHEMA.add(steps) }]);

const tables = (db: ReturnType<typeof openDb>) =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'extra_%'").all() as { name: string }[]).map(
    (t) => t.name,
  );
const version = (db: ReturnType<typeof openDb>) =>
  (db.prepare("SELECT version FROM module_migrations WHERE module = 'notes-extra'").get() as { version: number } | undefined)?.version;

test("module schema: a module's migrations run once, in order, and a new one runs on an existing database", () => {
  const path = join(mkdtempSync(join(tmpdir(), "radar-modschema-")), "radar.db");
  withSchema(["CREATE TABLE extra_a (id TEXT PRIMARY KEY);"]);
  let db = openDb(path);
  assert.deepEqual(tables(db), ["extra_a"]);
  assert.equal(version(db), 1);
  db.prepare("INSERT INTO extra_a (id) VALUES ('kept')").run();
  db.close();

  withSchema(["CREATE TABLE extra_a (id TEXT PRIMARY KEY);", "CREATE TABLE extra_b (id TEXT PRIMARY KEY);"]);
  db = openDb(path);
  assert.deepEqual(tables(db).sort(), ["extra_a", "extra_b"]);
  assert.equal(version(db), 2);
  assert.equal((db.prepare("SELECT count(*) AS n FROM extra_a").get() as { n: number }).n, 1, "the first ran once: its row is still there");
  assert.deepEqual(schemaDrift(db), []);
  db.close();
});

test("module schema: without the module, its tables stay and nothing reports them as drift", () => {
  const path = join(mkdtempSync(join(tmpdir(), "radar-modschema-")), "radar.db");
  withSchema(["CREATE TABLE extra_a (id TEXT PRIMARY KEY);"]);
  openDb(path).close();
  loadModules(MODULES);
  const db = openDb(path);
  assert.deepEqual(tables(db), ["extra_a"]);
  assert.deepEqual(schemaDrift(db), []);
  db.close();
});
