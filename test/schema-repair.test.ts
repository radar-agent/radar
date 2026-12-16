// A migration edited after it ran (a column added to one already applied): opening the database repairs the schema,
// and doctor's check sees the drift.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { MIGRATIONS, namedMigrations, openDb, schemaDrift } from "../src/data/db.ts";
import { CORE_MIGRATIONS, LEDGER } from "../src/data/schema.ts";
import { recordUsage } from "../src/harness/index.ts";

test("a database whose migration ran before it was edited gets the missing column on open, and nothing else changes", () => {
  const dir = mkdtempSync(join(tmpdir(), "radar-schema-"));
  try {
    const path = join(dir, "radar.db");
    const old = new DatabaseSync(path);
    MIGRATIONS.forEach((m, i) => {
      old.exec(i === 33 ? m.replace("ALTER TABLE usage ADD COLUMN session TEXT;", "") : m);
    });
    old.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
    old.exec(LEDGER);
    for (const m of namedMigrations(CORE_MIGRATIONS)) {
      old.exec(m.sql);
      old.prepare("INSERT INTO schema_migrations (name, at) VALUES (?, 1)").run(m.name);
    }
    old.exec(
      "INSERT INTO usage (at, harness, role, input, output, cache_read, cache_write, cost_usd, context_tokens, ms) VALUES (1, 'claude', 'coder', 1, 2, 3, 4, 0, 5, 6)",
    );
    assert.deepEqual(
      schemaDrift(old)
        .filter((d) => d.column)
        .map((d) => `${d.table}.${d.column}`),
      ["usage.session"],
      "what the incident's database lacked (a module's tables are made on open)",
    );
    assert.throws(
      () => old.prepare("INSERT INTO usage (at, harness, role, session) VALUES (1,'x','y','s')").run(),
      /no column named session/,
    );
    old.close();

    const db = openDb(path);
    assert.deepEqual(schemaDrift(db), []);
    recordUsage(
      db,
      "claude",
      "coder",
      null,
      { usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: 0 }, model: "opus", ms: 1, session: "abc" },
      10,
    );
    assert.deepEqual(
      (db.prepare("SELECT session FROM usage ORDER BY id").all() as { session: string | null }[]).map((r) => r.session),
      [null, "abc"],
      "old rows kept",
    );
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a database built by the migrations has no drift, and a normal open doesn't rebuild the schema to check", () => {
  const dir = mkdtempSync(join(tmpdir(), "radar-schema-"));
  try {
    const db = openDb(join(dir, "radar.db"));
    assert.deepEqual(schemaDrift(db), []);
    assert.ok(db.prepare("SELECT seq FROM cursors WHERE name = 'schema'").get(), "the migrations' hash is kept");
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
