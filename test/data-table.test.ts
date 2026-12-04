// The generic table CRUD (src/data/table.ts) every adapter is built from: equality filters, JSON columns, keys,
// conditional writes, and the per-handle statement cache.

import assert from "node:assert/strict";
import { test } from "node:test";
import { openDb, stmt } from "../src/data/db.ts";
import * as slots from "../src/data/tables/slots.ts";
import * as tickets from "../src/data/tables/tickets.ts";

const ticket = (id: string, o: Partial<tickets.TicketInsert> = {}): tickets.TicketInsert => ({
  id,
  title: id,
  created_by: "cli",
  created_at: 1,
  updated_at: 1,
  ...o,
});

test("data table: filters are equality, IN for an array (none for an empty one), IS NULL for null", () => {
  const db = openDb(":memory:");
  tickets.insert(db, ticket("rd-a", { status: "todo", priority: 1 }));
  tickets.insert(db, ticket("rd-b", { status: "review", priority: 0, repo: null }));
  tickets.insert(db, ticket("rd-c", { status: "done", priority: 3, assignee: "lead" }));
  assert.deepEqual(
    tickets.list(db, { status: ["todo", "review"] }, { order: [["priority", "asc"]] }).map((t) => t.id),
    ["rd-b", "rd-a"],
  );
  assert.deepEqual(tickets.list(db, { status: [] }), []);
  assert.deepEqual(
    tickets.list(db, { assignee: null }, { order: [["id", "desc"]] }).map((t) => t.id),
    ["rd-b", "rd-a"],
  );
  assert.equal(tickets.count(db, { status: "done" }), 1);
  assert.equal(tickets.exists(db, { id: "rd-z" }), false);
  assert.equal(tickets.find(db, { status: ["todo", "done"] }, { order: [["priority", "desc"]] })?.id, "rd-c");
  assert.throws(() => tickets.list(db, { nope: 1 } as never), /tickets has no column nope/);
});

test("data table: JSON columns are parsed on read and serialised on write", () => {
  const db = openDb(":memory:");
  tickets.insert(db, ticket("rd-a", { labels: ["x", "y"], acceptance: [{ text: "works", done: false }] }));
  const t = tickets.get(db, "rd-a");
  assert.deepEqual(t?.labels, ["x", "y"]);
  assert.deepEqual(t?.acceptance, [{ text: "works", done: false }]);
  tickets.patch(db, "rd-a", { labels: ["z"] });
  assert.equal((db.prepare("SELECT labels FROM tickets WHERE id = 'rd-a'").get() as { labels: string }).labels, '["z"]');
});

test("data table: composite keys, conditional writes, and no write without a filter", () => {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO repos (name, path, pool_size, base, created_at) VALUES ('app', '/tmp/app', 2, 'main', 1)").run();
  slots.insert(db, { repo: "app", idx: 0, path: "/tmp/s0" });
  slots.insert(db, { repo: "app", idx: 1, path: "/tmp/s1" });
  assert.equal(slots.patchWhere(db, { repo: "app", idx: 0, state: "leased" }, { state: "free" }), 0);
  assert.equal(slots.patch(db, { repo: "app", idx: 0 }, { state: "broken", broken_why: "dirty" }), 1);
  assert.equal(slots.get(db, { repo: "app", idx: 0 })?.broken_why, "dirty");
  assert.equal(slots.patch(db, { repo: "app", idx: 1 }, { broken_why: undefined }), 0, "undefined columns are left alone");
  assert.throws(() => slots.patchWhere(db, {}, { state: "free" }), /refusing to update every row/);
  assert.throws(() => slots.removeWhere(db, {}), /refusing to delete every row/);
  // A key with a missing part matches no row, as `WHERE repo = ? AND idx = ?` bound to NULL did: never every row.
  assert.equal(slots.get(db, { repo: "app", idx: undefined as unknown as number }), undefined);
  assert.equal(slots.remove(db, { repo: "app", idx: undefined as unknown as number }), 0);
  assert.equal(tickets.patch(db, undefined as unknown as string, { title: "x" }), 0);
  assert.equal(slots.remove(db, { repo: "app", idx: 1 }), 1);
  assert.equal(slots.count(db), 1);
});

test("data table: a statement is prepared once per handle", () => {
  const a = openDb(":memory:");
  const b = openDb(":memory:");
  assert.equal(stmt(a, "SELECT 1"), stmt(a, "SELECT 1"));
  assert.notEqual(stmt(a, "SELECT 1"), stmt(b, "SELECT 1"));
});
