// The lookups every process makes many times a second use an index, and the planner has statistics to choose between
// indexes with: a per-ticket count of one kind of event reads that ticket's events, not every event of that kind.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { type Db, openDb } from "../src/data/db.ts";

const dir = mkdtempSync(join(tmpdir(), "radar-plans-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const plan = (db: Db, sql: string) =>
  (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((r) => r.detail).join("\n");

test("a ticket's PRs and the latest event of a kind are index lookups", () => {
  const db = openDb(join(dir, "a.db"));
  assert.match(plan(db, "SELECT key, head_ref, base_ref FROM prs WHERE ticket = 'T-1'"), /USING INDEX prs_ticket/);
  assert.match(plan(db, "SELECT MAX(seq) AS seq FROM events WHERE kind = 'limit_lifted'"), /USING .*INDEX events_kind/);
  db.close();
});

test("with a grown event log, a per-ticket count of one kind reads the ticket's events", () => {
  const path = join(dir, "b.db");
  let db = openDb(path);
  const add = db.prepare("INSERT INTO events (ticket, actor, kind, payload, at) VALUES (?, 'test', ?, '{}', 0)");
  db.exec("BEGIN");
  for (let i = 0; i < 20_000; i++) add.run(`T-${i % 2000}`, i % 4 ? "agent_exit" : "pr_round");
  db.exec("COMMIT");
  db.close();
  db = openDb(path); // a process opening it later finds statistics to plan with
  assert.match(plan(db, "SELECT COUNT(*) FROM events WHERE ticket = 'T-7' AND kind = 'pr_round'"), /INDEX events_ticket/);
  db.close();
});
