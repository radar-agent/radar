// Named migrations (src/data/migrations/README.md): one file each, applied once by name after the positional ones, in
// name order, recorded in `schema_migrations`. Independent ones commute, so pull requests that each add one merge in
// any order. The positional lists are frozen. A module's folder (MODULE_SCHEMA) works the same way as core's.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, test } from "node:test";
import { pathToFileURL } from "node:url";
import { MODULES } from "../src/cli/modules.ts";
import { MIGRATIONS, MODULE_SCHEMA, moduleMigrations, namedMigrations, openDb, schemaDrift } from "../src/data/db.ts";
import { loadModules } from "../src/lib/modules.ts";

afterEach(() => {
  loadModules(MODULES);
});

const scratch = (prefix: string) => mkdtempSync(join(tmpdir(), `radar-named-${prefix}-`));
const folder = (files: Record<string, string>, dir = scratch("dir")) => {
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), `export default \`\n${sql}\n\`;\n`);
  return dir;
};
const url = (dir: string) => pathToFileURL(`${dir}/`);
/** A test module with one positional table, extra_a, and the named migrations in `dir`. */
const withModule = (dir: string) =>
  loadModules([
    ...MODULES,
    {
      id: "notes-extra",
      doc: "a test module with named migrations",
      register: () => MODULE_SCHEMA.add(["CREATE TABLE extra_a (id TEXT PRIMARY KEY);"], url(dir)),
    },
  ]);
const ledger = (db: DatabaseSync) =>
  (db.prepare("SELECT name FROM schema_migrations ORDER BY rowid").all() as { name: string }[]).map((r) => r.name);
const log = (db: DatabaseSync) => (db.prepare("SELECT name FROM extra_log ORDER BY n").all() as { name: string }[]).map((r) => r.name);
/** The schema as SQLite keeps it, in a stable order: two databases with the same are the same shape. */
const shape = (db: DatabaseSync) =>
  (
    db
      .prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY type, name")
      .all() as { type: string; name: string; sql: string }[]
  ).map((r) => `${r.type} ${r.name}: ${r.sql}`);

test("named migrations: each applies once, in name order, after the positional ones, and re-opening is a no-op", () => {
  // Written out of order on purpose: the name orders them, not the disk.
  const dir = folder({
    "20261216-second.ts": "INSERT INTO extra_log (name) VALUES ('second');",
    "20261215-first.ts":
      "ALTER TABLE extra_a ADD COLUMN note TEXT;\nCREATE TABLE extra_log (n INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);\nINSERT INTO extra_log (name) VALUES ('first');",
  });
  withModule(dir);
  const path = join(scratch("db"), "radar.db");
  let db = openDb(path);
  assert.deepEqual(log(db), ["first", "second"], "in name order, each once");
  assert.deepEqual(
    ledger(db).filter((n) => n.startsWith("notes-extra/")),
    ["notes-extra/20261215-first", "notes-extra/20261216-second"],
  );
  assert.ok(
    (db.prepare("PRAGMA table_info(extra_a)").all() as { name: string }[]).some((c) => c.name === "note"),
    "it ran after the module's positional migration made extra_a",
  );
  const at = db.prepare("SELECT name, at FROM schema_migrations ORDER BY name").all();
  db.close();

  db = openDb(path);
  assert.deepEqual(log(db), ["first", "second"], "re-opening runs nothing again");
  assert.deepEqual(db.prepare("SELECT name, at FROM schema_migrations ORDER BY name").all(), at);
  assert.deepEqual(schemaDrift(db), []);
  db.close();
});

test("named migrations: a database at the latest positional version, from before named migrations, picks them up", () => {
  const path = join(scratch("db"), "radar.db");
  const old = new DatabaseSync(path);
  for (const m of MIGRATIONS) old.exec(m);
  old.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
  old.exec("INSERT INTO repos (name, path, pool_size, base, created_at) VALUES ('my-app', '/nowhere/my-app', 2, 'main', 1)");
  old.close();

  withModule(folder({ "20261215-first.ts": "CREATE TABLE extra_log (n INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);" }));
  const db = openDb(path);
  assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, MIGRATIONS.length);
  const core = readdirSync(new URL("../src/data/migrations/", import.meta.url))
    .filter((f) => f.endsWith(".ts"))
    .map((f) => f.slice(0, -3))
    .sort();
  const modules = moduleMigrations().flatMap(([id, m]) => m.named.map((n) => `${id}/${n.name}`));
  assert.equal(modules.at(-1), "notes-extra/20261215-first");
  assert.deepEqual(ledger(db), [...core, ...modules], "core's named migrations, then each module's in load order");
  assert.deepEqual(log(db), []);
  assert.equal((db.prepare("SELECT count(*) AS n FROM repos").get() as { n: number }).n, 1, "nothing else touched");
  assert.deepEqual(schemaDrift(db), []);
  db.close();
});

test("named migrations: two added by separate pull requests give the same database whichever merges first", () => {
  const a = { "20261215-alpha.ts": "CREATE TABLE extra_alpha (id TEXT PRIMARY KEY);\nCREATE INDEX extra_alpha_id ON extra_alpha (id);" };
  const b = { "20261216-beta.ts": "ALTER TABLE extra_a ADD COLUMN beta INTEGER NOT NULL DEFAULT 0;" };
  const merged = (first: Record<string, string>, second: Record<string, string>) => {
    const dir = folder(first);
    const path = join(scratch("db"), "radar.db");
    withModule(dir);
    openDb(path).close(); // the first pull request merged and ran
    folder(second, dir); // then the second one lands
    const db = openDb(path);
    const out = { shape: shape(db), ran: ledger(db).sort() };
    db.close();
    return out;
  };
  const ab = merged(a, b);
  const ba = merged(b, a);
  assert.deepEqual(ba, ab);
  withModule(folder({ ...a, ...b }));
  const fresh = openDb(join(scratch("db"), "radar.db"));
  assert.deepEqual(shape(fresh), ab.shape, "and the same as a fresh database");
  fresh.close();
});

test("named migrations: drift and repair see them; one edited after it ran gets what it lacks", () => {
  const path = join(scratch("db"), "radar.db");
  withModule(folder({ "20261215-notes.ts": "CREATE TABLE extra_notes (id TEXT PRIMARY KEY);" }));
  openDb(path).close();
  // The same migration, edited after it ran: by name it has run, so only the repair can add the column.
  withModule(
    folder({
      "20261215-notes.ts":
        "CREATE TABLE extra_notes (id TEXT PRIMARY KEY, body TEXT);\nCREATE INDEX extra_notes_body ON extra_notes (body);",
    }),
  );
  const raw = new DatabaseSync(path);
  assert.deepEqual(
    schemaDrift(raw).map((d) => `${d.table}${d.column ? `.${d.column}` : ""}${d.index ? ` ${d.index}` : ""}`),
    ["extra_notes.body", "extra_notes extra_notes_body"],
  );
  raw.close();
  const db = openDb(path);
  assert.deepEqual(schemaDrift(db), []);
  assert.deepEqual(
    ledger(db).filter((n) => n.startsWith("notes-extra/")),
    ["notes-extra/20261215-notes"],
  );
  db.close();
});

test("named migrations: a folder is read in name order, other files ignored, and a misnamed or empty one refused", () => {
  const dir = folder({ "20261216-b.ts": "SELECT 2;", "20261215-a.ts": "SELECT 1;" });
  writeFileSync(join(dir, "README.md"), "# not a migration\n");
  assert.deepEqual(
    namedMigrations(url(dir)).map((m) => m.name),
    ["20261215-a", "20261216-b"],
  );
  assert.deepEqual(namedMigrations(url(join(dir, "missing"))), [], "a folder with nothing to compile isn't there in dist/");
  assert.throws(() => namedMigrations(url(folder({ "stream-defaults.ts": "SELECT 1;" }))), /stream-defaults\.ts.*<YYYYMMDD>-<slug>/);
  const empty = scratch("dir");
  writeFileSync(join(empty, "20261215-nothing.ts"), "export default 42;\n");
  assert.throws(() => namedMigrations(url(empty)), /20261215-nothing\.ts.*SQL/);
});

test("named migrations: the core's folder loads, every name fits, and none is also positional", () => {
  const core = namedMigrations(new URL("../src/data/migrations/", import.meta.url));
  for (const m of core) assert.ok(!MIGRATIONS.includes(m.sql), `${m.name} repeats a positional migration`);
});

test("the positional migration lists are frozen: a new migration is a file of its own", () => {
  const where = "add a new migration as a file of its own: src/data/migrations/<YYYYMMDD>-<slug>.ts (src/data/migrations/README.md)";
  assert.equal(MIGRATIONS.length, 53, `MIGRATIONS is frozen: ${where}`);
  assert.equal(
    createHash("sha256").update(MIGRATIONS.join("\0")).digest("hex"),
    "0c529e01d035df4b2a82a7ed2d742f39445447e19a53bdabb79ef165cf280aa8",
    `MIGRATIONS is frozen, and a migration that has shipped is never edited: ${where}`,
  );
  // A module's own list, the same: its new migrations go in its data/migrations/ folder.
  const frozen: Record<string, number> = { evals: 2, plugins: 4, workflows: 1, flows: 2 };
  for (const [module, steps] of moduleMigrations())
    assert.equal(
      steps.positional.length,
      frozen[module] ?? 0,
      `${module}'s positional migrations are frozen: add a new one as a file of its own in src/${module}/data/migrations/`,
    );
});
