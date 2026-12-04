// The one database: SQLite through node:sqlite (no native addon), WAL mode, schema migrations applied in order
// (src/data/schema.ts). Current state lives in tables (fast queries for the ready queue and the UI); every change also
// appends to `events`, which a trigger keeps append-only, so history can be audited and replayed.
//
// This is the data layer's root: the connection, transactions, the event log's one writer, and the statement cache the
// table adapters (src/data/tables/) and queries (src/data/queries/) share. Nothing outside src/data/ holds SQL.

import { DatabaseSync, type StatementSync } from "node:sqlite";
import { redactValue } from "../lib/redact.ts";
import { nowMs } from "../lib/time.ts";
import { MIGRATIONS, repairSchema, schemaHash } from "./schema.ts";

export type Db = DatabaseSync;

export { type Drift, MIGRATIONS, repairSchema, schemaDrift } from "./schema.ts";

const statements = new WeakMap<Db, Map<string, StatementSync>>();

/** The prepared statement for `sql` on this handle: prepared on first use and reused after, so an adapter called in a
 *  loop or on every tick prepares nothing. node:sqlite resets a statement after each run/get/all, and SQLite re-prepares
 *  one whose schema changed, so reuse is safe. SQL built from a shape (an IN list, a patch's columns) caches per shape. */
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

export function openDb(path: string): Db {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
  migrate(db);
  return db;
}

function migrate(db: Db): void {
  const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  for (let v = version; v < MIGRATIONS.length; v++) {
    tx(db, () => {
      db.exec(MIGRATIONS[v] as string);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
  // A migration's number only runs once, so one edited after it ran (an agent's change running live mid-edit) leaves
  // the database short of what the code expects: `table usage has no column named session`. Whenever the migrations'
  // text changes, compare with a fresh build and add what's missing. Kept by hash, so a normal open costs nothing.
  const hash = schemaHash();
  const seen = db.prepare("SELECT seq FROM cursors WHERE name = 'schema'").get() as { seq: number } | undefined;
  if (seen?.seq === hash) return;
  tx(db, () => {
    repairSchema(db);
    db.prepare("INSERT INTO cursors (name, seq) VALUES ('schema', ?) ON CONFLICT(name) DO UPDATE SET seq = excluded.seq").run(hash);
  });
}

/** Runs `fn` in one IMMEDIATE transaction (takes the write lock up front, so two writers never interleave). */
let savepoints = 0;
/** Runs fn in a transaction; inside one already (a dry run, a caller's tx), as a savepoint of it. */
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
