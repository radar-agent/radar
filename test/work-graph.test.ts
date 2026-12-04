// The work graph and the workstream pages (src/ui/work.ts): every ticket in a scope, done ones included, coloured by
// where it stands, with its worker, its PR rounds, and a stream's roles, agents and timeline.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { event } from "../src/data/db.ts";
import { createAsk } from "../src/inbox/asks.ts";
import { addRepo } from "../src/pool/pool.ts";
import { holdStream } from "../src/tasks/autonomy.ts";
import { createStream, patchStream } from "../src/tasks/streams.ts";
import { claim, createTicket, patchTicket, relate } from "../src/tasks/tickets.ts";
import { parseScope, ScopeError, streamList, streamPage, workGraph } from "../src/ui/work.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => {
  w = world();
});
afterEach(() => w.cleanup());

const DAY = 86_400_000;

function seed() {
  const repo = addRepo(w.pc, { path: w.clone, pool_size: 3 }).name;
  const epic = createTicket(w.db, "human:me", { title: "Loans", type: "epic" });
  createStream(w.db, "t", 6, "cult", { match: { epics: [epic.id] }, reserve: 1 });
  const t = (title: string, o: { status?: "backlog" | "todo" } = {}) => {
    const x = createTicket(w.db, "human:me", { title, repo, ...o });
    relate(w.db, "human:me", epic.id, x.id, "parent_of");
    return x;
  };
  const schema = t("Schema for batches");
  const api = t("Batch API");
  const ui = t("Batch board");
  const parked = t("Flaky import", { status: "backlog" });
  const asking = t("Which stage names?");
  relate(w.db, "human:me", schema.id, api.id, "blocks");
  relate(w.db, "human:me", api.id, ui.id, "blocks");
  patchTicket(w.db, "human:me", schema.id, { status: "done" });
  const { epoch } = claim(w.db, "human:me", api.id, "worker-1", 60_000);
  w.db
    .prepare("INSERT INTO workers (ticket, epoch, cwd, started_at, route, machine) VALUES (?,?,?,?,?,?)")
    .run(api.id, epoch, "/x", Date.now() - 5 * 60_000, "claude/subscription/opus@high", "local");
  w.db.prepare("UPDATE tickets SET last_error = 'tests failed', attempts = 3 WHERE id = ?").run(parked.id);
  createAsk(w.db, "agent:lead", { ticket: asking.id, question: "Stage names?" });
  w.db
    .prepare(
      "INSERT INTO prs (key, owner, name, number, kind, ticket, url, state, created_at, updated_at) VALUES ('o/r#7','o','r',7,'ours',?, 'https://x/7','OPEN',0,0)",
    )
    .run(api.id);
  event(w.db, "radar", "pr_round", api.id, { pr: "o/r#7", round: 1 });
  event(w.db, "radar", "pr_round", api.id, { pr: "o/r#7", round: 2 });
  w.db
    .prepare("INSERT INTO worker_messages (ticket, epoch, text, sender, at) VALUES (?,?,?,?,?)")
    .run(api.id, epoch, "use the batch id, not the name", "agent:lead", Date.now());
  const loose = createTicket(w.db, "human:me", { title: "Unrelated chore" });
  return { repo, epic, schema, api, ui, parked, asking, loose };
}

test("a stream's graph has every ticket in it, done ones too, coloured by where each stands, with its worker and rounds", () => {
  const s = seed();
  const g = workGraph(w.db, parseScope("stream:cult"));
  const by = Object.fromEntries(g.nodes.map((n) => [n.id, n]));
  assert.deepEqual(
    new Set(Object.keys(by)),
    new Set([s.epic.id, s.schema.id, s.api.id, s.ui.id, s.parked.id, s.asking.id]),
    "the epic and all its tickets, not the loose one",
  );
  assert.equal(by[s.schema.id]?.tone, "done");
  assert.equal(by[s.api.id]?.tone, "working");
  assert.equal(by[s.api.id]?.worker?.route, "claude/subscription/opus@high");
  assert.deepEqual(by[s.api.id]?.pr, { key: "o/r#7", url: "https://x/7", state: "OPEN", rounds: 2 });
  assert.equal(by[s.ui.id]?.tone, "queued");
  assert.equal(by[s.ui.id]?.ready, false, "blocked by the running one");
  assert.equal(by[s.parked.id]?.tone, "failed");
  assert.equal(by[s.asking.id]?.tone, "waiting", "an open ask waits on you");
  assert.equal(by[s.asking.id]?.ready, true);
  assert.equal(by[s.ui.id]?.epic, s.epic.id);
  assert.ok(
    g.edges.some((e) => e.src === s.schema.id && e.dst === s.api.id && e.kind === "blocks"),
    "a done blocker's edge stays",
  );
  assert.ok(g.edges.some((e) => e.src === s.epic.id && e.kind === "parent_of"));
});

test("scopes: everything, an epic, a repo, General; done tickets older than a week drop out of the wide ones", () => {
  const s = seed();
  assert.ok(workGraph(w.db, parseScope(undefined)).nodes.some((n) => n.id === s.loose.id));
  assert.equal(workGraph(w.db, parseScope(`epic:${s.epic.id}`)).nodes.length, 6);
  assert.equal(workGraph(w.db, parseScope(`repo:${s.repo}`)).nodes.length, 5);
  assert.deepEqual(
    workGraph(w.db, parseScope("stream:general")).nodes.map((n) => n.id),
    [s.loose.id],
  );
  const later = Date.now() + 8 * DAY;
  const wide = workGraph(w.db, parseScope(`repo:${s.repo}`), { now: later });
  assert.ok(!wide.nodes.some((n) => n.id === s.schema.id));
  assert.equal(wide.hiddenDone, 1);
  assert.ok(
    workGraph(w.db, parseScope("stream:cult"), { now: later }).nodes.some((n) => n.id === s.schema.id),
    "a stream keeps its whole history",
  );
  assert.throws(() => parseScope("team:x"), ScopeError);
  assert.throws(() => workGraph(w.db, parseScope("stream:nope")), ScopeError);
});

test("a stream's page: counts, roles with their tickets, the agent working now, the timeline, and the streams list", () => {
  const s = seed();
  const p = streamPage(w.db, "cult");
  assert.equal(p.stream?.reserve, 1);
  assert.deepEqual(
    { ...p.counts },
    { tickets: 6, open: 5, running: 1, ready: 1, waiting: 1, done: 1, failed: 1, cancelled: 0, messages: 1 },
  );
  const coder = p.roles.find((r) => r.role === "coder");
  assert.equal(coder?.total, 5);
  assert.equal(coder?.done, 1);
  assert.deepEqual(coder?.routes, ["claude/subscription/opus@high"]);
  assert.ok(
    coder?.tickets.every((t) => t.by === "you"),
    "the person filed them all",
  );
  createTicket(w.db, "agent:lead", { title: "Backfill the loan ledger", repo: s.repo, labels: ["stream:cult"] });
  assert.ok(
    streamPage(w.db, "cult")
      .roles.flatMap((r) => r.tickets)
      .some((t) => t.title === "Backfill the loan ledger" && t.by === "radar"),
    "Radar filed this one",
  );
  assert.deepEqual(
    p.agents.map((a) => a.ticket),
    [s.api.id],
  );
  assert.ok(p.timeline.some((m) => m.kind === "tell" && m.text.includes("batch id")));
  assert.ok(p.timeline.some((m) => m.kind === "pr_round" && m.text === "PR round 2 on o/r#7"));
  const list = streamList(w.db);
  assert.deepEqual(
    list.map((x) => x.name),
    ["cult", "general"],
  );
  assert.equal(list[0]?.running, 1);
  assert.equal(streamPage(w.db, "general").general, true);
  // The header's driving facts (docs/plans/driving.md): goal, milestone, autonomy, a hold.
  assert.deepEqual(p.drive.autonomy, { level: 2, name: "queue", ceiling: 3, pinned: false });
  assert.equal(p.drive.held, null);
  patchStream(w.db, "human:t", 6, "cult", { goal: "Ship the cult", milestone: "Batch ids", done_when: "merged" });
  holdStream(w.db, "human:t", "cult", { why: "waiting on design" });
  const held = streamPage(w.db, "cult", { cfg: { ...w.cfg, autonomy: 1 } }).drive;
  assert.deepEqual(
    [held.goal, held.milestone, held.done_when, held.held?.why, held.autonomy.level],
    ["Ship the cult", "Batch ids", "merged", "waiting on design", 1],
  );
});
