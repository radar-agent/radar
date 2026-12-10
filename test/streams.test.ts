// Workstreams (src/tasks/streams.ts): which stream a ticket is in, the rules a set of streams keeps, how the conductor
// shares workers and checkouts between them and General, and lanes becoming streams.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test } from "node:test";
import { MIGRATIONS } from "../src/data/db.ts";
import { checkInvariants } from "../src/invariants/invariants.ts";
import { addRepo, lease, updateRepo } from "../src/pool/pool.ts";
import { createStream, deleteStream, patchStream, StreamRoom, streamOf, streamWarnings } from "../src/tasks/streams.ts";
import { claim, createTicket, getTicket, relate, type Ticket } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => {
  w = world();
});
afterEach(() => w.cleanup());

const of = (t: Ticket) => streamOf(w.db, getTicket(w.db, t.id) as Ticket);

test("which stream: own, then its PR's branches, its epic, a label, a title, its base, its repo, else General", () => {
  const repo = addRepo(w.pc, { path: w.clone, pool_size: 3 }).name;
  createStream(w.db, "t", 6, "catalog", { match: { bases: ["radar/catalog--trunk"] } });
  createStream(w.db, "t", 6, "ui", { match: { titles: ["Design system"] } });
  createStream(w.db, "t", 6, "web", { match: { repos: [repo] } });
  const epic = createTicket(w.db, "agent:lead", { title: "Loans", type: "epic" });
  createStream(w.db, "t", 6, "loans", { match: { epics: [epic.id] } });

  const plain = createTicket(w.db, "agent:lead", { title: "Fix login" });
  assert.deepEqual(of(plain), { stream: null, from: "matches no stream" });
  const inRepo = createTicket(w.db, "agent:lead", { title: "Fix login", repo });
  assert.deepEqual(of(inRepo), { stream: "web", from: `repo ${repo}` });
  const onTrunk = createTicket(w.db, "agent:lead", { title: "Catalog step 4", repo, base: "radar/catalog--trunk" });
  assert.deepEqual(of(onTrunk), { stream: "catalog", from: "base radar/catalog--trunk" }, "its base beats its repo");
  const titled = createTicket(w.db, "agent:lead", { title: "Design system: header", repo, base: "radar/catalog--trunk" });
  assert.equal(of(titled).stream, "ui", "a title beats a base");
  const labelled = createTicket(w.db, "agent:lead", { title: "Design system: footer", repo, labels: ["stream:catalog"] });
  assert.equal(of(labelled).stream, "catalog", "a label beats a title");
  const child = createTicket(w.db, "agent:lead", { title: "Design system: rows", repo, labels: ["stream:catalog"] });
  relate(w.db, "agent:lead", epic.id, child.id, "parent_of");
  assert.deepEqual(of(child), { stream: "loans", from: `epic ${epic.id}` }, "its epic beats its labels");
  assert.equal(of(epic).stream, "loans", "the epic itself is in it");
  const own = createTicket(w.db, "agent:lead", { title: "Design system: rows 2", repo, stream: "web" });
  relate(w.db, "agent:lead", epic.id, own.id, "parent_of");
  assert.deepEqual(of(own), { stream: "web", from: `ticket ${own.id}` }, "its own stream beats everything");
  assert.throws(() => createTicket(w.db, "agent:lead", { title: "x", stream: "nope" }), /no stream named nope/);
});

test("a PR's round runs in the stream of the PR's branches: a shepherd ticket on a trunk's PR is the trunk's", () => {
  const repo = addRepo(w.pc, { path: w.clone, pool_size: 3 }).name;
  createStream(w.db, "t", 6, "catalog", { match: { bases: ["radar/catalog--trunk"] } });
  const t = createTicket(w.db, "conductor", { title: "PR #113: Catalog wave 2", repo, role: "shepherd", labels: ["pr"] });
  assert.equal(of(t).stream, null);
  w.db
    .prepare(
      "INSERT INTO prs (key, owner, name, number, kind, repo, ticket, head_ref, base_ref, created_at, updated_at) VALUES ('acme/app#113','acme','app',113,'ours',?,?,'radar/catalog--trunk','master',0,0)",
    )
    .run(repo, t.id);
  assert.deepEqual(of(t), { stream: "catalog", from: "PR acme/app#113" });
});

test("the rules: reserves and checkouts leave General one, a cap holds the reserve, repos exist; a hollow reserve is a warning", () => {
  const repo = addRepo(w.pc, { path: w.clone, pool_size: 2 }).name;
  assert.throws(() => createStream(w.db, "t", 3, "a", { reserve: 3 }), /reserve 3 of 3 workers: leave General at least one/);
  createStream(w.db, "t", 3, "a", { reserve: 1 });
  assert.throws(() => createStream(w.db, "t", 3, "b", { reserve: 2 }), /reserve 3 of 3/, "counted across streams");
  assert.throws(() => createStream(w.db, "t", 3, "b", { checkouts: { [repo]: 2 } }), /2 of clone's 2 checkouts/);
  assert.throws(() => createStream(w.db, "t", 3, "b", { checkouts: { nope: 1 } }), /no repo nope/);
  assert.throws(() => createStream(w.db, "t", 3, "b", { reserve: 1, cap: 0 }), /cap is a number of workers, 1 or more/);
  assert.throws(() => patchStream(w.db, "t", 3, "a", { reserve: 2, cap: 1 }), /cap \(1\) is below its reserve \(2\)/);
  assert.throws(() => createStream(w.db, "t", 3, "general", {}), /not "general"/);
  assert.throws(() => createStream(w.db, "t", 3, "b", { match: { titles: ["("] } }), /isn't a valid regex/);
  assert.throws(() => createStream(w.db, "t", 3, "a", {}), /already a stream a/);

  const { warnings } = patchStream(w.db, "t", 3, "a", { match: { repos: [repo] } });
  assert.match(
    warnings[0] ?? "",
    /a reserves 1 worker\(s\) but no checkouts in clone: when that pool is full, its tickets there still wait \(--checkouts clone=1\)/,
  );
  const fixed = patchStream(w.db, "t", 3, "a", { checkouts: { [repo]: 1 } });
  assert.deepEqual(fixed.warnings, []);
  assert.deepEqual(streamWarnings(w.db, fixed.stream), []);
  assert.throws(() => updateRepo(w.pc, repo, { pool_size: 1 }), /leave General at least one/, "a smaller pool keeps the rule too");

  const t = createTicket(w.db, "agent:lead", { title: "x", stream: "a" });
  deleteStream(w.db, "t", "a");
  assert.equal(getTicket(w.db, t.id)?.stream, null, "its tickets go back to General");
});

// The conductor's view of one tick. `run` claims tickets as running in a stream.
function room(maxWorkers: number, ready: Ticket[]) {
  return new StreamRoom(w.db, maxWorkers, ready);
}
const running = (stream: string | null, n: number) => {
  for (let i = 0; i < n; i++) {
    const t = createTicket(w.db, "agent:lead", { title: `running ${i}`, ...(stream ? { stream } : {}) });
    claim(w.db, "conductor", t.id, `w-${t.id}`, 60_000);
  }
};

test("workers: a stream's reserve is its own, a cap bounds it, General gets what's left", () => {
  createStream(w.db, "t", 4, "catalog", { reserve: 2, cap: 3 });
  const catalog = createTicket(w.db, "agent:lead", { title: "catalog work", stream: "catalog" });
  const gen = createTicket(w.db, "agent:lead", { title: "other work" });
  running(null, 2);
  let r = room(4, [catalog, gen]);
  assert.deepEqual(
    r.worker(null),
    { why: "General's workers are busy; the rest are reserved for streams (catalog 2)" },
    "4 workers, 2 reserved: General's 2 are busy",
  );
  assert.deepEqual(r.worker("catalog"), { via: "reserve" });
  running("catalog", 2);
  r = room(4, [catalog, gen]);
  assert.match((r.worker("catalog") as { why: string }).why, /catalog's 2 reserved worker\(s\) are busy and General's are too/);
  r = room(6, [catalog, gen]);
  assert.deepEqual(r.worker("catalog"), { via: "general" }, "past its reserve, it may use General's");
  r.took("catalog", "general");
  assert.deepEqual(r.worker("catalog"), { why: "stream catalog is at its cap (3 running)" });
  assert.deepEqual(r.worker(null), { via: "general" }, "6 - 2 reserved = 4 for General; 2 + 1 used");
});

test("lending: a stream with nothing ready lends its idle reserve, workers and checkouts; with work ready it doesn't", () => {
  const repo = addRepo(w.pc, { path: w.clone, pool_size: 3 }).name;
  createStream(w.db, "t", 3, "catalog", { reserve: 1, checkouts: { [repo]: 1 }, lend: true });
  createStream(w.db, "t", 3, "ui", { checkouts: { [repo]: 1 } });
  const gen = createTicket(w.db, "agent:lead", { title: "other work", repo });
  running(null, 2);
  let r = room(3, [gen]);
  assert.deepEqual(r.worker(null), { via: "general" }, "catalog has nothing ready: its worker is lent");
  assert.deepEqual(r.groups(null, repo), [null, "catalog"], "and its checkout; ui doesn't lend");
  assert.deepEqual(r.groups("ui", repo), ["ui", null, "catalog"]);
  const catalog = createTicket(w.db, "agent:lead", { title: "catalog work", stream: "catalog", repo });
  r = room(3, [gen, catalog]);
  assert.match(
    (r.worker(null) as { why: string }).why,
    /reserved for streams \(catalog 1\)/,
    "catalog has work ready: its reserve is its own again",
  );
  assert.deepEqual(r.groups(null, repo), [null]);
  assert.deepEqual(r.worker("catalog"), { via: "reserve" });
});

test("invariant stream-reserve-respected: a stream's checkout taken by other work is flagged unless the stream lends", () => {
  const repo = addRepo(w.pc, { path: w.clone, pool_size: 3 }).name;
  createStream(w.db, "t", 3, "catalog", { checkouts: { [repo]: 1 } });
  const take = () => {
    const t = createTicket(w.db, "agent:lead", { title: "other work", repo });
    claim(w.db, "conductor", t.id, `w-${t.id}`, 60_000);
    lease(w.pc, t.id, { deps: false, groups: ["catalog"] }); // a path that ignored the stream's reserve
    return t.id;
  };
  const id = take();
  const v = checkInvariants(w.db, 0, ["stream-reserve-respected"]);
  assert.equal(v.length, 1);
  assert.match(v[0]?.what ?? "", new RegExp(`${id} \\(General\\) leased clone/slot-\\d, reserved for stream catalog, which doesn't lend`));
  patchStream(w.db, "t", 3, "catalog", { lend: true });
  assert.deepEqual(checkInvariants(w.db, 0, ["stream-reserve-respected"]), [], "lent: fine");
});

test("start order: a higher-priority stream's tickets go first, otherwise the order they came in", () => {
  createStream(w.db, "t", 6, "hot", { priority: 5 });
  const a = createTicket(w.db, "agent:lead", { title: "a" });
  const b = createTicket(w.db, "agent:lead", { title: "b", stream: "hot" });
  const c = createTicket(w.db, "agent:lead", { title: "c" });
  assert.deepEqual(
    room(6, [a, b, c])
      .order([a, b, c])
      .map((t) => t.title),
    ["b", "a", "c"],
  );
});

test("lanes become streams: the same checkouts, matches and landing; two repos' lanes of one name, one stream", () => {
  const db = new DatabaseSync(":memory:");
  for (const m of MIGRATIONS.slice(0, 32)) db.exec(m);
  const lanes = (l: unknown[]) => JSON.stringify(l);
  db.prepare(
    "INSERT INTO repos (name, path, pool_size, base, created_at, lanes) VALUES ('web', '/w', 4, 'main', 0, ?), ('api', '/a', 3, 'main', 0, ?)",
  ).run(
    lanes([
      { name: "ui", slots: 1, match: "Design system", pr: false },
      { name: "exp", slots: 2 },
    ]),
    lanes([{ name: "ui", slots: 1 }]),
  );
  db.prepare(
    "INSERT INTO slots (repo, idx, path, state, lane) VALUES ('web', 1, '/p1', 'free', 'ui'), ('web', 2, '/p2', 'free', NULL)",
  ).run();
  db.exec(MIGRATIONS[32] as string);
  const rows = db.prepare("SELECT name, match, checkouts, land FROM streams ORDER BY name").all();
  assert.deepEqual(
    rows.map((r) => ({ ...r })),
    [
      { name: "exp", match: "{}", checkouts: '{"web":2}', land: null },
      { name: "ui", match: '{"titles":["Design system"]}', checkouts: '{"web":1,"api":1}', land: "local" },
    ],
  );
  assert.deepEqual(
    db
      .prepare("SELECT idx, stream FROM slots ORDER BY idx")
      .all()
      .map((r) => ({ ...r })),
    [
      { idx: 1, stream: "ui" },
      { idx: 2, stream: null },
    ],
  );
  assert.equal(db.prepare("SELECT 1 FROM pragma_table_info('repos') WHERE name = 'lanes'").get(), undefined);
});
