import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { event } from "../src/data/db.ts";
import { internalIds } from "../src/forge/outbound.ts";
import { checkInvariants } from "../src/invariants/invariants.ts";
import {
  addNote,
  assignToRun,
  blockersOf,
  branchName,
  claim,
  createTicket,
  getTicket,
  heartbeat,
  readyTickets,
  relate,
  release,
  setStatus,
  staleClaims,
  wantWorker,
} from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

describe("ready queue", () => {
  test("a blocked ticket isn't ready until its blocker is done", () => {
    const a = createTicket(w.db, "t", { title: "schema" });
    const b = createTicket(w.db, "t", { title: "api", blockedBy: [a.id] });
    assert.deepEqual(
      readyTickets(w.db).map((t) => t.id),
      [a.id],
    );
    assert.deepEqual(
      blockersOf(w.db, b.id).map((t) => t.id),
      [a.id],
    );
    setStatus(w.db, "t", a.id, "done");
    assert.deepEqual(
      readyTickets(w.db).map((t) => t.id),
      [b.id],
    );
  });

  test("orders by priority, then by how much each unblocks", () => {
    const low = createTicket(w.db, "t", { title: "low", priority: 3 });
    const hub = createTicket(w.db, "t", { title: "hub", priority: 2 });
    const leaf = createTicket(w.db, "t", { title: "leaf", priority: 2 });
    createTicket(w.db, "t", { title: "x", blockedBy: [hub.id] });
    createTicket(w.db, "t", { title: "y", blockedBy: [hub.id] });
    assert.deepEqual(
      readyTickets(w.db).map((t) => t.id),
      [hub.id, leaf.id, low.id],
    );
  });

  test("backlog and deferred tickets aren't ready", () => {
    createTicket(w.db, "t", { title: "later", status: "backlog" });
    assert.equal(readyTickets(w.db).length, 0);
  });
});

describe("relations", () => {
  test("a blocking cycle is refused", () => {
    const a = createTicket(w.db, "t", { title: "a" });
    const b = createTicket(w.db, "t", { title: "b", blockedBy: [a.id] });
    const c = createTicket(w.db, "t", { title: "c", blockedBy: [b.id] });
    assert.throws(() => relate(w.db, "t", c.id, a.id, "blocks"), /cycle/);
  });

  test("a parent can't be done while a child is open", () => {
    const p = createTicket(w.db, "t", { title: "epic", type: "epic" });
    createTicket(w.db, "t", { title: "child", parent: p.id });
    assert.throws(() => setStatus(w.db, "t", p.id, "done"), /open children/);
  });
});

describe("claims", () => {
  test("only one claimant wins", () => {
    const t = createTicket(w.db, "t", { title: "x" });
    claim(w.db, "t", t.id, "w1", 60_000);
    assert.throws(() => claim(w.db, "t", t.id, "w2", 60_000), /in_progress|claimed/);
  });

  test("a stale epoch can't heartbeat or release (fencing)", () => {
    const t = createTicket(w.db, "t", { title: "x" });
    const first = claim(w.db, "t", t.id, "w1", 1, 1000);
    // The lease expired; the claim is given back and claimed again.
    release(w.db, "t", t.id, first.epoch, { to: "todo" });
    const second = claim(w.db, "t", t.id, "w2", 60_000);
    assert.throws(() => heartbeat(w.db, t.id, first.epoch, 60_000), /stale/);
    assert.throws(() => release(w.db, "t", t.id, first.epoch, { to: "done" }), /stale/);
    release(w.db, "t", t.id, second.epoch, { to: "done" });
  });

  test("the branch is fixed at the first claim and never renamed", () => {
    const t = createTicket(w.db, "t", { title: "Hoist @acme/forms into the shared install" });
    const c1 = claim(w.db, "t", t.id, "w", 60_000);
    w.db.prepare("UPDATE tickets SET title = 'Something else entirely' WHERE id = ?").run(t.id);
    release(w.db, "t", t.id, c1.epoch, { to: "todo", error: "boom" }, { maxAttempts: 5, retryBaseMs: 0 });
    const c2 = claim(w.db, "t", t.id, "w", 60_000, Date.now() + 1);
    assert.equal(c1.ticket.branch, "radar/hoist-acme-forms-shared-install");
    assert.equal(c2.ticket.branch, c1.ticket.branch, "a retitled ticket keeps its branch");
  });

  test("a branch name is a few words of the title, for people reading the forge, and no internal id", () => {
    assert.equal(branchName("radar/", "feat(catalog): Book search slice 1"), "radar/book-search-slice-1");
    assert.equal(branchName("radar/", "Hoist @acme/forms into the shared install"), "radar/hoist-acme-forms-shared-install");
    // "ask-reason" has the shape of an ask's id, which the push guard refuses.
    assert.equal(branchName("radar/", "Ask for a reason on every invitation record"), "radar/reason-every-invitation-record");
    assert.deepEqual(internalIds(branchName("radar/", "Ask for a reason on every invitation record")), []);
    assert.equal(
      branchName("agent/", `${"a ".repeat(30)}supercalifragilisticexpialidocious-and-then-some-more-letters`),
      "agent/supercalifragilisticexpialidocious-then",
      "filler dropped, at most 40 characters of words",
    );
    assert.equal(branchName("radar/", "???"), "radar/change", "no usable words");
    const used = new Set(["radar/fix-login", "radar/fix-login-2"]);
    assert.equal(
      branchName("radar/", "Fix login", (n) => used.has(n)),
      "radar/fix-login-3",
      "a taken name gets a number",
    );
  });

  test("two tickets with one title get two branches; a branch in the repo or on its remote counts as taken", () => {
    const a = createTicket(w.db, "t", { title: "Fix login" });
    const b = createTicket(w.db, "t", { title: "Fix login" });
    assert.equal(claim(w.db, "t", a.id, "w", 60_000).ticket.branch, "radar/fix-login");
    assert.equal(claim(w.db, "t", b.id, "w", 60_000).ticket.branch, "radar/fix-login-2");
  });

  test("failures back off, then park in backlog for a human", () => {
    const t = createTicket(w.db, "t", { title: "x" });
    let now = 1_000_000;
    for (let i = 1; i <= 3; i++) {
      const c = claim(w.db, "t", t.id, "w", 60_000, now);
      const after = release(w.db, "t", t.id, c.epoch, { to: "todo", error: "launch failed" }, { maxAttempts: 3, retryBaseMs: 1000 }, now);
      if (i < 3) {
        assert.equal(after.status, "todo");
        assert.equal(after.defer_until, now + 1000 * 2 ** (i - 1));
        assert.equal(readyTickets(w.db, now).length, 0, "not ready during backoff");
        now = (after.defer_until as number) + 1;
      } else {
        assert.equal(after.status, "backlog");
        assert.equal(after.last_error, "launch failed");
      }
    }
    assert.equal(readyTickets(w.db, now + 10 ** 9).length, 0, "parked tickets never auto-retry");
  });

  test("failures that were all quick deaths never park the ticket; one real failure among them does", () => {
    const policy = { maxAttempts: 3, retryBaseMs: 1000 };
    const fail = (id: string, now: number, quick: boolean) => {
      const c = claim(w.db, "t", id, "w", 60_000, now);
      event(w.db, `agent:worker-${id}`, "agent_exit", id, { code: 1, ms: quick ? 3000 : 400_000, usd: quick ? 0 : 1, quick });
      return release(w.db, "t", id, c.epoch, { to: "todo", error: "agent exited with code 1", quick }, policy, now);
    };
    const t = createTicket(w.db, "t", { title: "quick" });
    let now = 1_000_000;
    for (let i = 1; i <= 5; i++) {
      const after = fail(t.id, now, true);
      assert.equal(after.status, "todo", `quick death ${i} doesn't park`);
      assert.ok(after.attempts <= 2);
      now = (after.defer_until as number) + 1;
    }
    const u = createTicket(w.db, "t", { title: "mixed" });
    now = 1_000_000;
    let after = fail(u.id, now, false);
    now = (after.defer_until as number) + 1;
    after = fail(u.id, now, true);
    now = (after.defer_until as number) + 1;
    after = fail(u.id, now, true);
    assert.equal(after.status, "backlog", "a real failure behind the count: the third attempt parks");
  });

  test("the quick-deaths-never-park invariant catches a ticket parked by quick deaths alone", () => {
    const t = createTicket(w.db, "t", { title: "x" });
    for (let i = 1; i <= 3; i++) {
      event(w.db, `agent:worker-${t.id}`, "agent_exit", t.id, { code: 1, ms: 4000, usd: 0, quick: true });
      event(w.db, "agent:worker", "released", t.id, {
        epoch: i,
        to: i < 3 ? "todo" : "backlog",
        attempts: i,
        parked: i === 3,
        error: "agent exited with code 1",
      });
    }
    assert.deepEqual(
      checkInvariants(w.db, 0, ["quick-deaths-never-park"]).map((v) => v.invariant),
      ["quick-deaths-never-park"],
    );
  });

  test("a run that handed work back starts the attempt count over", () => {
    const t = createTicket(w.db, "t", { title: "x" });
    const policy = { maxAttempts: 3, retryBaseMs: 0 };
    let c = claim(w.db, "t", t.id, "w", 60_000);
    release(w.db, "t", t.id, c.epoch, { to: "todo", error: "boom" }, policy);
    c = claim(w.db, "t", t.id, "w", 60_000, Date.now() + 1);
    assert.equal(release(w.db, "t", t.id, c.epoch, { to: "todo", error: "boom" }, policy).attempts, 2);
    c = claim(w.db, "t", t.id, "w", 60_000, Date.now() + 2);
    assert.equal(release(w.db, "t", t.id, c.epoch, { to: "todo", handedBack: true }, policy).attempts, 0, "the gate sent it back");
    c = claim(w.db, "t", t.id, "w", 60_000, Date.now() + 3);
    assert.equal(release(w.db, "t", t.id, c.epoch, { to: "todo" }, policy).attempts, 0);
    c = claim(w.db, "t", t.id, "w", 60_000, Date.now() + 4);
    const after = release(w.db, "t", t.id, c.epoch, { to: "todo", error: "boom" }, policy);
    assert.equal(after.attempts, 1);
    assert.equal(after.status, "todo");
  });

  test("expired leases show up as stale", () => {
    const t = createTicket(w.db, "t", { title: "x" });
    claim(w.db, "t", t.id, "w", 10, 1000);
    assert.deepEqual(
      staleClaims(w.db, 2000).map((x) => x.id),
      [t.id],
    );
  });
});

test("the event log is append-only", () => {
  const t = createTicket(w.db, "t", { title: "x" });
  addNote(w.db, "t", t.id, "hello");
  assert.throws(() => w.db.exec("UPDATE events SET kind = 'x'"), /append-only/);
  assert.throws(() => w.db.exec("DELETE FROM events"), /append-only/);
});

test("a run holds its ticket in_progress; a worker claims it only when the run asks for one, and a claim takes the request", () => {
  const t = createTicket(w.db, "t", { title: "cart" });
  const held = assignToRun(w.db, "radar", t.id, "its workflow runs it");
  assert.equal(held.status, "in_progress");
  assert.equal(held.claimed_by, null, "a run holds it; no worker is on it");
  assert.ok(!readyTickets(w.db).some((r) => r.id === t.id), "nothing asked for a worker");
  assert.throws(() => claim(w.db, "conductor", t.id, "w1", 60_000));
  assert.equal(wantWorker(w.db, "radar", t.id, "build"), true);
  assert.equal(wantWorker(w.db, "radar", t.id, "build"), false, "asked once");
  assert.ok(readyTickets(w.db).some((r) => r.id === t.id));
  const { epoch } = claim(w.db, "conductor", t.id, "w1", 60_000);
  const claimed = getTicket(w.db, t.id);
  assert.deepEqual([claimed?.status, claimed?.claimed_by, claimed?.wants_worker], ["in_progress", "w1", 0]);
  // While a worker is on it, nobody else moves it. With no workflow run recorded as its owner, a release to todo is the queue's.
  assert.throws(() => setStatus(w.db, "radar", t.id, "review"));
  release(w.db, "agent:worker-x", t.id, epoch, { to: "todo" });
  assert.equal(getTicket(w.db, t.id)?.status, "todo");
  assignToRun(w.db, "radar", t.id, "its workflow runs it");
  wantWorker(w.db, "radar", t.id, "build");
  setStatus(w.db, "radar", t.id, "review");
  assert.equal(getTicket(w.db, t.id)?.wants_worker, 0, "a move clears the request");
});
