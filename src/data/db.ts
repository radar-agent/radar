// The data layer's root: the SQLite connection (node:sqlite, WAL), migrations (src/data/schema.ts), transactions, the
// event log's one writer, and the statement cache shared by src/data/tables/ and src/data/queries/. Current state lives
// in tables; every change also appends to `events`, which a trigger keeps append-only. No SQL outside src/data/.

import { DatabaseSync, type StatementSync } from "node:sqlite";
import { redactValue } from "../lib/redact.ts";
import { nowMs } from "../lib/time.ts";
import { CORE_MIGRATIONS, LEDGER, MIGRATIONS, moduleMigrations, type Named, namedMigrations, repairSchema, schemaHash } from "./schema.ts";

export type Db = DatabaseSync;

export {
  type Drift,
  MIGRATIONS,
  MODULE_SCHEMA,
  moduleMigrations,
  type Named,
  namedMigrations,
  repairSchema,
  schemaDrift,
} from "./schema.ts";

const statements = new WeakMap<Db, Map<string, StatementSync>>();

/** The prepared statement for `sql` on this handle, prepared on first use and cached. Reuse is safe: node:sqlite resets a
 *  statement after each call and SQLite re-prepares one whose schema changed. */
export function stmt(db: Db, sql: string): StatementSync {
  let m = statements.get(db);
  if (!m) statements.set(db, (m = new Map()));
  let s = m.get(sql);
  if (!s) {
    if (m.size >= 2000) m.clear(); // shapes are few; this only bounds a runaway caller
    s = db.prepare(sql);
    m.set(sql, s);
  }
  return s;
}

/** How long a write waits for another process's write lock before failing with "database is locked". The conductor,
 *  each worker, every agent's hook, the hub and the lead's commands share one database, and a release or a heartbeat
 *  that gives up costs a checkout or a run; waiting is cheap next to that. */
export const BUSY_TIMEOUT_MS = 30_000;

export function openDb(path: string): Db {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}; PRAGMA foreign_keys = ON;`);
  migrate(db);
  // The planner's statistics (sqlite_stat1): without them SQLite guesses between indexes, and on events it guesses
  // wrong (events_kind for a per-ticket count). Analyzes only tables that are new or have grown a lot since; otherwise
  // a no-op, so every process may run it on open. The limit bounds a first run on a large database.
  db.exec("PRAGMA analysis_limit = 1000; PRAGMA optimize = 0x10002;");
  return db;
}

function migrate(db: Db): void {
  // Positional migrations by number. Each step checks again under the write lock, as another process may have run it.
  const version = () => (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  for (let v = version(); v < MIGRATIONS.length; v++)
    tx(db, () => {
      if (version() !== v) return;
      db.exec(MIGRATIONS[v] as string);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()) db.exec(LEDGER);
  const ran = new Set((db.prepare("SELECT name FROM schema_migrations").all() as { name: string }[]).map((r) => r.name));
  applyNamed(db, ran, "", namedMigrations(CORE_MIGRATIONS));
  for (const [module, { positional, named }] of moduleMigrations()) {
    const at = () =>
      (db.prepare("SELECT version FROM module_migrations WHERE module = ?").get(module) as { version: number } | undefined)?.version ?? 0;
    for (let v = at(); v < positional.length; v++)
      tx(db, () => {
        if (at() !== v) return;
        db.exec(positional[v] as string);
        db.prepare(
          "INSERT INTO module_migrations (module, version) VALUES (?, ?) ON CONFLICT(module) DO UPDATE SET version = excluded.version",
        ).run(module, v + 1);
      });
    applyNamed(db, ran, `${module}/`, named);
  }
  // A migration runs once (by number or by name), so one edited after it ran leaves the database short of what the code
  // expects. When the migrations' text changes (by hash), compare with a fresh build and add what's missing.
  const hash = schemaHash();
  const seen = db.prepare("SELECT seq FROM cursors WHERE name = 'schema'").get() as { seq: number } | undefined;
  if (seen?.seq === hash) return;
  tx(db, () => {
    repairSchema(db);
    db.prepare("INSERT INTO cursors (name, seq) VALUES ('schema', ?) ON CONFLICT(name) DO UPDATE SET seq = excluded.seq").run(hash);
  });
}

/** Runs each named migration not in `ran`, in order, each in its own transaction with its record in `schema_migrations`
 *  (`prefix` + its name). Checked again under the write lock, as another process may have run it. */
function applyNamed(db: Db, ran: Set<string>, prefix: string, named: Named[]): void {
  for (const m of named) {
    const name = prefix + m.name;
    if (ran.has(name)) continue;
    tx(db, () => {
      if (db.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(name)) return;
      db.exec(m.sql);
      db.prepare("INSERT INTO schema_migrations (name, at) VALUES (?, ?)").run(name, nowMs());
    });
  }
}

let savepoints = 0;
/** Runs `fn` in an IMMEDIATE transaction (the write lock up front, so two writers never interleave); inside one
 *  already, as a savepoint of it. */
export function tx<T>(db: Db, fn: () => T): T {
  if (db.isTransaction) {
    const sp = `sp${++savepoints}`;
    db.exec(`SAVEPOINT ${sp}`);
    try {
      const out = fn();
      db.exec(`RELEASE ${sp}`);
      return out;
    } catch (e) {
      db.exec(`ROLLBACK TO ${sp}`);
      db.exec(`RELEASE ${sp}`);
      throw e;
    }
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

export type Actor = string;

export function event(db: Db, actor: Actor, kind: string, ticket: string | null, payload: object = {}): void {
  stmt(db, "INSERT INTO events (ticket, actor, kind, payload, at) VALUES (?, ?, ?, ?, ?)").run(
    ticket,
    actor,
    kind,
    JSON.stringify(redactValue(payload)), // the event log is shown everywhere: never a secret in it
    nowMs(),
  );
}
