import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { consoleLogger } from "../src/lib/log.ts";
import { lease, slotsOf } from "../src/pool/pool.ts";
import { type Ctx, perform, RESOURCES, type Record_, ResourceError } from "../src/resources/registry.ts";
import { claim, getTicket, release } from "../src/tasks/tickets.ts";
import { g, type World, world } from "./helpers.ts";

let w: World;
let c: Ctx;
beforeEach(() => {
  w = world();
  c = { db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("test", "off"), actor: "human:test" };
});
afterEach(() => w.cleanup());

const create = (res: string, input: Record_) => perform(c, res, "create", { input }) as Record_;
const patch = (res: string, id: string, input: Record_) => perform(c, res, "patch", { id, input }) as Record_;
const get = (res: string, id: string) => perform(c, res, "get", { id }) as Record_;
const del = (res: string, id: string) => perform(c, res, "delete", { id }) as Record_;
const trashCount = () => readdirSync(w.home.trash).filter((n) => !n.startsWith(".")).length;
const startTicket = (repo = "clone") => {
  const t = create("ticket", { title: "work", repo });
  claim(w.db, "t", t.id as string, "w", 60_000);
  lease(w.pc, t.id as string);
  return t.id as string;
};

describe("repo", () => {
  test("create, read and patch every setting, with each change recorded", () => {
    create("repo", { path: w.clone, pool_size: "2" });
    const r = patch("repo", "clone", {
      push_remote: "origin",
      push_on: "review",
      branch_prefix: "agents/",
      install: "npm ci",
      lockfiles: "package-lock.json",
    });
    assert.equal(r.push_remote, "origin");
    assert.equal(r.push_on, "review");
    assert.deepEqual(r.install, ["npm", "ci"]);
    assert.deepEqual(r.remotes, ["origin"]);
    const ev = perform(c, "event", "list", { filter: { kind: "repo_updated" } }) as Record_[];
    assert.deepEqual(((ev[0] as Record_).payload as { changes: Record<string, unknown> }).changes.push_on, ["never", "review"]);
  });

  test("settings are validated against the clone", () => {
    create("repo", { path: w.clone });
    assert.throws(() => patch("repo", "clone", { push_remote: "nope" }), /isn't a remote/);
    assert.throws(() => patch("repo", "clone", { push_on: "done" }), /needs a push_remote/);
    assert.throws(() => patch("repo", "clone", { base: "no-such-branch" }), /doesn't exist/);
    assert.throws(() => patch("repo", "clone", { name: "other" }), /can't change/);
    assert.throws(() => patch("repo", "clone", { created_at: "1" }), /read-only/);
    assert.throws(() => patch("repo", "clone", { colour: "red" }), /no field colour/);
  });

  test("lowering pool_size trashes free slots above it, and refuses while one is leased", () => {
    create("repo", { path: w.clone, pool_size: "2" });
    startTicket();
    const second = startTicket(); // holds slot-2
    assert.throws(() => patch("repo", "clone", { pool_size: "1" }), /leased/);
    patch("ticket", second, { status: "cancelled" }); // hands slot-2 back
    const r = patch("repo", "clone", { pool_size: "1" });
    assert.equal(r.pool_size, 1);
    assert.equal((r.trashed as string[]).length, 1);
    assert.deepEqual(
      slotsOf(w.db, "clone").map((s) => s.idx),
      [1],
    );
    assert.equal(trashCount(), 1);
  });

  test("a slot can't be forced free while it's leased", () => {
    create("repo", { path: w.clone });
    startTicket();
    assert.throws(() => patch("slot", "clone/slot-1", { state: "free" }), ResourceError);
    assert.throws(() => del("slot", "clone/slot-1"), /leased/);
  });

  test("delete is refused while tickets are open, then trashes slots and leaves the clone alone", () => {
    create("repo", { path: w.clone });
    const id = startTicket();
    assert.throws(() => del("repo", "clone"), /open tickets/);
    patch("ticket", id, { status: "cancelled" });
    del("repo", "clone");
    assert.equal(trashCount(), 1);
    assert.ok(existsSync(join(w.clone, ".git")));
    const branch = getTicket(w.db, id)?.branch as string;
    assert.equal(g(w.clone, "branch", "--list", branch).replace("*", "").trim(), branch, "branch kept");
  });
});

describe("pushing", () => {
  const publish = () => {
    const bare = join(w.dir, "pub.git");
    mkdirSync(bare);
    g(bare, "init", "-q", "--bare");
    g(w.clone, "remote", "add", "pub", bare);
    return bare;
  };

  test("nothing is pushed unless a push remote is set", () => {
    const bare = publish();
    create("repo", { path: w.clone });
    const id = startTicket();
    patch("ticket", id, { status: "review" });
    assert.equal(g(bare, "branch", "--list"), "");
  });

  test("push_on review pushes the ticket's branch when it's handed back", () => {
    const bare = publish();
    create("repo", { path: w.clone, push_remote: "pub", push_on: "review" });
    const id = startTicket();
    patch("ticket", id, { status: "review", handoff: "ready" });
    assert.ok(g(bare, "branch", "--list").includes(getTicket(w.db, id)?.branch as string));
    assert.equal(getTicket(w.db, id)?.handoff, "ready");
  });
});

describe("ticket", () => {
  test("patch records old and new values in one event", () => {
    const t = create("ticket", { title: "a", priority: "3" });
    patch("ticket", t.id as string, { title: "b", priority: "1", labels: "api,urgent" });
    const ev = perform(c, "event", "list", { filter: { ticket: t.id as string, kind: "updated" } }) as Record_[];
    assert.deepEqual(((ev[0] as Record_).payload as { changes: object }).changes, {
      title: ["a", "b"],
      priority: [3, 1],
      labels: [[], ["api", "urgent"]],
    });
  });

  test("changing a claimed ticket's status hands its checkout back", () => {
    create("repo", { path: w.clone });
    const id = startTicket();
    patch("ticket", id, { status: "done" });
    assert.equal(getTicket(w.db, id)?.status, "done");
    assert.equal(slotsOf(w.db, "clone")[0]?.state, "free");
  });

  test("once the branch exists the repo is fixed, and the base moves only while the ticket isn't running", () => {
    create("repo", { path: w.clone });
    const id = startTicket();
    assert.throws(() => patch("ticket", id, { repo: null }), /its repo is fixed/);
    g(w.clone, "branch", "radar/ui--trunk");
    assert.throws(() => patch("ticket", id, { base: "radar/ui--trunk" }), /is running .*once it's handed back/);
    patch("ticket", id, { status: "review" });
    assert.throws(() => patch("ticket", id, { base: "no-such-branch" }), /has no branch no-such-branch/);
    patch("ticket", id, { base: "radar/ui--trunk" });
    assert.equal(getTicket(w.db, id)?.base, "radar/ui--trunk", "a ticket filed with the wrong base is put right");
  });

  test("context is editable markdown", () => {
    const t = create("ticket", { title: "a", context: "# Spec\n\nDo it." });
    assert.match(get("ticket", t.id as string).context as string, /Do it/);
    patch("ticket", t.id as string, { context: "# Spec v2" });
    assert.match(get("ticket", t.id as string).context as string, /v2/);
  });

  test("delete works for a ticket that never started; one with history must be cancelled", () => {
    const fresh = create("ticket", { title: "oops" });
    del("ticket", fresh.id as string);
    assert.equal(getTicket(w.db, fresh.id as string), null);
    create("repo", { path: w.clone });
    const worked = startTicket();
    assert.throws(() => del("ticket", worked), /cancel it instead/);
  });

  test("moving a parked ticket back to todo resets its attempts", () => {
    const t = create("ticket", { title: "x" });
    const id = t.id as string;
    for (let i = 0; i < 3; i++) {
      const cl = claim(w.db, "t", id, "w", 60_000, Date.now() + i * 10 ** 7);
      release(w.db, "t", id, cl.epoch, { to: "todo", error: "boom" }, { maxAttempts: 3, retryBaseMs: 1 }, Date.now() + i * 10 ** 7);
    }
    assert.equal(getTicket(w.db, id)?.status, "backlog");
    patch("ticket", id, { status: "todo" });
    assert.equal(getTicket(w.db, id)?.attempts, 0);
  });
});

describe("events, config and the schema", () => {
  test("events can be read but never changed", () => {
    create("ticket", { title: "x" });
    assert.throws(() => perform(c, "event", "patch", { id: "1", input: { kind: "y" } }), /append-only/);
    assert.throws(() => perform(c, "event", "delete", { id: "1" }), /append-only/);
  });

  test("config is patched with validation", () => {
    assert.equal(patch("config", "config", { maxWorkers: "5" }).maxWorkers, 5);
    assert.throws(() => patch("config", "config", { heartbeatMs: "999999999" }), /twice heartbeatMs/);
    assert.throws(() => patch("config", "config", { nope: "1" }), /no field/);
  });

  test("every writable field has a type the CLI can coerce", () => {
    for (const r of RESOURCES)
      for (const [k, f] of Object.entries(r.fields)) if (f.access !== "ro") assert.ok(f.type, `${r.name}.${k} has a type`);
  });
});

test("a follow-up a worker files is in its parent's repo unless it says otherwise", () => {
  create("repo", { path: w.clone });
  const parent = create("ticket", { title: "wave 1", repo: "clone" });
  const follow = (input: Record_) =>
    getTicket(w.db, create("ticket", { title: "found it", discovered_from: parent.id, ...input }).id as string)?.repo ?? null;
  assert.equal(follow({}), "clone", "inherited: it's code in the same repo");
  assert.equal(follow({ repo: "none" }), null, "--repo none: research");
  assert.equal(follow({ role: "researcher" }), null, "a role says what it is");
  assert.equal(getTicket(w.db, create("ticket", { title: "fresh" }).id as string)?.repo ?? null, null, "no parent, nothing to inherit");
});
