// The trackers module (src/trackers/): a repo's tracker, a ticket's issue (linked, filed by `radar new`, or marked
// internal), what its PR says (the key in the title, the line that closes or names it), the refusal of a PR without
// one where the repo requires issues, and the conductor's sync: In Review on open, Done on merge, a parent closed only
// once every child is, relations mirrored, failures retried and then told. A fake tracker stands in for Linear; the
// Linear adapter itself is checked against a faked fetch. Nothing reaches the network.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { parse } from "../src/cli/args.ts";
import newCommand from "../src/cli/commands/new.ts";
import type { Ctx } from "../src/cli/context.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { nowMs, setClock } from "../src/lib/time.ts";
import { addRepo } from "../src/pool/pool.ts";
import { createPr, prOpening, syncPrs } from "../src/prs/prs.ts";
import { ticketFacts } from "../src/resources/registry.ts";
import { setSecret } from "../src/secrets/vault.ts";
import { createTicket, getTicket, listTickets, relate, type Ticket } from "../src/tasks/tickets.ts";
import * as moves from "../src/trackers/data/issue-moves.ts";
import { addTracker } from "../src/trackers/index.ts";
import { exemptIssue, issueOf, linkIssue, setRepoTracker } from "../src/trackers/issues.ts";
import { linear } from "../src/trackers/linear/index.ts";
import { forgetTries, MAX_TRIES, syncTrackers } from "../src/trackers/sync.ts";
import { type Issue, type IssueState, type Tracker, TrackerError } from "../src/trackers/tracker.ts";
import { FakeGitHub, snap } from "./fakes.ts";
import { g, type World, world } from "./helpers.ts";

/** A tracker in memory: issues by key, each with a state and a parent; what Radar filed, related and moved. */
class FakeTracker implements Tracker {
  name = "fake";
  label = "Fake";
  team = "a team's key (ENG)";
  issues = new Map<string, { title: string; state: IssueState; parent: string | null }>();
  created: { team: string; project: string | null; milestone: string | null; title: string; description: string }[] = [];
  related: string[] = [];
  moved: string[] = [];
  /** Calls that fail before the next one goes through. */
  down = 0;
  next = 200;
  add(key: string, o: { title?: string; state?: IssueState; parent?: string | null } = {}) {
    this.issues.set(key, { title: o.title ?? `Issue ${key}`, state: o.state ?? "open", parent: o.parent ?? null });
  }
  private call() {
    if (this.down > 0) {
      this.down--;
      throw new TrackerError("the tracker is down");
    }
  }
  parse(ref: string) {
    const m = /^([A-Za-z]+-\d+)$/.exec(ref.trim()) ?? /\/issue\/([A-Za-z]+-\d+)/.exec(ref);
    return m ? (m[1] as string).toUpperCase() : null;
  }
  async lookup(_c: unknown, key: string): Promise<Issue> {
    this.call();
    const i = this.issues.get(key);
    if (!i) throw new TrackerError(`no issue ${key}`);
    const children = [...this.issues].filter(([, x]) => x.parent === key);
    return {
      key,
      title: i.title,
      url: `https://tracker.example/issue/${key}`,
      state: i.state,
      parent: i.parent,
      children: children.map(([k, x]) => ({ key: k, finished: x.state === "done" || x.state === "cancelled" })),
    };
  }
  async create(
    _c: unknown,
    place: { team: string; project: string | null; milestone: string | null },
    o: { title: string; description: string },
  ) {
    this.call();
    this.created.push({ ...place, ...o });
    const key = `${place.team}-${this.next++}`;
    this.add(key, { title: o.title });
    return this.lookup(null, key);
  }
  async relate(_c: unknown, a: string, kind: "blocks" | "parent", b: string) {
    this.call();
    this.related.push(`${a} ${kind} ${b}`);
    if (kind === "parent") (this.issues.get(b) as { parent: string | null }).parent = a;
  }
  async move(_c: unknown, key: string, to: "review" | "done") {
    this.call();
    const i = this.issues.get(key);
    if (!i) throw new TrackerError(`no issue ${key}`);
    if (i.state === "done" || i.state === "cancelled") return;
    this.moved.push(`${key} ${to}`);
    i.state = to;
  }
}

let w: World;
let fake: FakeTracker;
let untrack: () => void;
const LEAD = "agent:lead";
beforeEach(() => {
  setClock(Date.parse("2026-12-10T09:00:00Z"));
  w = world();
  fake = new FakeTracker();
  untrack = addTracker(fake);
  forgetTries();
});
afterEach(() => {
  untrack();
  w.cleanup();
});

const setup = () => {
  const repo = addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const gh = new FakeGitHub();
  const c = {
    db: w.db,
    home: w.home,
    cfg: { ...w.cfg, prPowers: "push-reply" as const },
    log: consoleLogger("t", "off"),
    gh,
    slugOf: () => "acme/app",
  };
  return { repo, gh, c };
};

/** A ticket with a branch of its own and a commit on it, ready to open its PR. */
const ready = (title: string, branch: string): Ticket => {
  const t = createTicket(w.db, LEAD, { title, repo: "clone" });
  w.db.prepare("UPDATE tickets SET branch = ?, status = 'in_progress' WHERE id = ?").run(branch, t.id);
  g(w.clone, "checkout", "-q", "-b", branch, "main");
  writeFileSync(join(w.clone, `${branch.replace(/\W/g, "-")}.txt`), `${title}\n`);
  g(w.clone, "add", ".");
  g(w.clone, "commit", "-qm", title);
  return getTicket(w.db, t.id) as Ticket;
};

const sync = () => syncTrackers({ db: w.db, home: w.home, log: consoleLogger("t", "off") });
const ctx = (actor = LEAD): Ctx => ({ db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off"), actor });

test("a ticket's PR names its issue in its title and closes it in its body; an issue with children is only named", async () => {
  const { repo, gh, c } = setup();
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake", team: "ENG" });
  fake.add("ENG-123", { title: "Login fails on 502" });
  const t = ready("Retry login on 502", "radar/login-retry");
  await linkIssue({ db: w.db, home: w.home, actor: LEAD }, t.id, "https://tracker.example/issue/eng-123");
  assert.equal(issueOf(w.db, t.id)?.key, "ENG-123", "a link is read as the issue's key");
  assert.deepEqual(ticketFacts(w, getTicket(w.db, t.id) as Ticket), [
    { label: "Issue", text: "ENG-123 Login fails on 502", url: "https://tracker.example/issue/ENG-123" },
  ]);

  createPr(c, "agent:worker-x", {
    ticket: getTicket(w.db, t.id) as Ticket,
    repo,
    cwd: w.clone,
    title: "Retry login on 502",
    body: "Why and how.",
    draft: false,
  });
  const opened = gh.created[0] as { title: string; body: string };
  assert.equal(opened.title, "ENG-123: Retry login on 502");
  assert.equal(opened.body, "Why and how.\n\nCloses ENG-123");

  // An umbrella issue (it has children) is named, never closed, by a PR: it closes once its children are done.
  fake.add("ENG-100", { title: "Customers can sign in again" });
  fake.add("ENG-101", { parent: "ENG-100" });
  const u = ready("Sign-in, the last part", "radar/sign-in");
  await linkIssue({ db: w.db, home: w.home, actor: LEAD }, u.id, "ENG-100");
  createPr(c, "agent:worker-x", {
    ticket: getTicket(w.db, u.id) as Ticket,
    repo,
    cwd: w.clone,
    title: "ENG-100: the last part",
    body: "Part of ENG-100, the rest.",
    draft: false,
  });
  const second = gh.created[1] as { title: string; body: string };
  assert.equal(second.title, "ENG-100: the last part", "a title that names the issue already isn't named twice");
  assert.equal(second.body, "Part of ENG-100, the rest.", "a body that names the issue already isn't given a second line");
});

test("a repo that requires issues opens no PR for work without one, before anything is pushed; internal work opens as written", async () => {
  const { repo, gh, c } = setup();
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake", required: true });
  const t = ready("Retry login on 502", "radar/login-retry");
  assert.throws(
    () => createPr(c, "agent:worker-x", { ticket: t, repo, cwd: w.clone, title: "Retry login on 502", body: "Why.", draft: false }),
    /clone needs every pull request to name its Fake issue, and .* has none/,
  );
  assert.equal(gh.created.length, 0);
  assert.throws(() => g(w.upstream, "rev-parse", "--verify", "radar/login-retry"), "nothing was pushed");
  assert.match(ticketFacts(w, t)[0]?.text ?? "", /none yet: its pull request needs one/);

  exemptIssue(w.db, LEAD, t.id, "a fix to the team's CI, not product work");
  createPr(c, "agent:worker-x", { ticket: t, repo, cwd: w.clone, title: "Retry login on 502", body: "Why.", draft: false });
  assert.deepEqual(
    gh.created.map((x) => (x as { title: string }).title),
    ["Retry login on 502"],
  );
  assert.equal(ticketFacts(w, t)[0]?.text, "none: internal work (a fix to the team's CI, not product work)");
});

test("a PR carrying several tickets' work (a trunk's) closes each one's issue, and names them in its title only when there's one", async () => {
  const { repo } = setup();
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake", required: true });
  fake.add("ENG-1");
  fake.add("ENG-2");
  const a = createTicket(w.db, LEAD, { title: "One", repo: "clone" });
  const b = createTicket(w.db, LEAD, { title: "Two", repo: "clone" });
  const x = createTicket(w.db, LEAD, { title: "Three", repo: "clone" });
  const lc = { db: w.db, home: w.home, actor: LEAD };
  await linkIssue(lc, a.id, "ENG-1");
  await linkIssue(lc, b.id, "ENG-2");
  const all = [a, b, x].map((t) => getTicket(w.db, t.id) as Ticket);
  const o = { db: w.db, cfg: w.cfg, repo, head: "trunk/q4", title: "trunk/q4", body: "Work landed." };
  assert.throws(() => prOpening({ ...o, tickets: all }), /has none/, "one ticket without an issue stops the trunk's PR too");
  exemptIssue(w.db, LEAD, x.id, "Radar's own setup");
  assert.deepEqual(prOpening({ ...o, tickets: all }), { title: "trunk/q4", body: "Work landed.\n\nCloses ENG-1\nCloses ENG-2" });
  await linkIssue(lc, b.id, "ENG-1");
  assert.deepEqual(prOpening({ ...o, tickets: all }), { title: "ENG-1: trunk/q4", body: "Work landed.\n\nCloses ENG-1" });
});

test("issues move as the work does: In Review when the PR opens, Done when it merges, and a parent only once every child is done", async () => {
  const { repo, gh, c } = setup();
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake", team: "ENG" });
  await sync(); // the first pass starts from now: nothing that happened before is replayed
  fake.add("ENG-100", { title: "A customer can't sign in" });
  fake.add("ENG-101", { parent: "ENG-100" });
  fake.add("ENG-102", { parent: "ENG-100" });
  const t = ready("Retry login on 502", "radar/login-retry");
  await linkIssue({ db: w.db, home: w.home, actor: LEAD }, t.id, "ENG-101");
  const r = createPr(c, "agent:worker-x", {
    ticket: getTicket(w.db, t.id) as Ticket,
    repo,
    cwd: w.clone,
    title: "Retry",
    body: "Why.",
    draft: false,
  });
  await sync();
  assert.deepEqual(fake.moved, ["ENG-101 review"]);

  gh.set(snap(Number(r.key.split("#")[1]), { state: "MERGED", headRef: "radar/login-retry" }));
  syncPrs({ ...c, home: w.home });
  await sync();
  assert.deepEqual(fake.moved, ["ENG-101 review", "ENG-101 done"]);
  assert.equal(fake.issues.get("ENG-100")?.state, "open", "the parent waits for ENG-102");

  // Its other child is done in the tracker; the parent is looked at again within the hour, and closes.
  (fake.issues.get("ENG-102") as { state: IssueState }).state = "done";
  setClock(nowMs() + 61 * 60_000);
  await sync();
  assert.equal(fake.issues.get("ENG-100")?.state, "done");
  assert.equal(w.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'issue_parent_closed'").get()?.n, 1);
});

test("radar new links an issue, files one where the repo requires it (mirroring blocked-by), marks internal work, and refuses what it can't file", async () => {
  setup();
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake", team: "ENG", project: "Sign-in", milestone: "Beta", required: true });
  fake.add("ENG-5", { title: "Sessions expire too soon" });
  const run = async (argv: string[], actor = LEAD) => {
    const before = new Set(listTickets(w.db).map((t) => t.id));
    await (newCommand as { run: (c: Ctx, a: ReturnType<typeof parse>) => Promise<number> }).run(ctx(actor), parse(argv));
    return listTickets(w.db).find((t) => !before.has(t.id)) as Ticket;
  };
  const linked = await run(["Keep sessions for a day", "--repo", "clone", "--issue", "eng-5"]);
  assert.equal(issueOf(w.db, linked.id)?.key, "ENG-5");

  const filed = await run(["Refresh tokens quietly", "--repo", "clone", "--brief", "Refresh before expiry.", "--blocked-by", linked.id]);
  assert.equal(issueOf(w.db, filed.id)?.key, "ENG-200");
  assert.deepEqual(fake.created, [
    { team: "ENG", project: "Sign-in", milestone: "Beta", title: "Refresh tokens quietly", description: "Refresh before expiry." },
  ]);
  await sync();
  assert.deepEqual(fake.related, ["ENG-5 blocks ENG-200"], "the blocker's issue blocks the new one");

  const internal = await run(["Tune Radar's checkout steps", "--repo", "clone", "--internal", "Radar's own setup"]);
  assert.equal(issueOf(w.db, internal.id)?.exempt, "Radar's own setup");

  const proposal = await run(["A worker's idea", "--repo", "clone"], "agent:worker-rd-aaaaaa");
  assert.equal(issueOf(w.db, proposal.id), null, "a worker's proposal waits for its lead");
  assert.equal(fake.created.length, 1);

  const count = listTickets(w.db).length;
  await assert.rejects(
    run(["See the other one", "--repo", "clone", "--brief", `Like ${linked.id}.`]),
    /Radar's internal ids.*--issue-body/s,
  );
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake", team: "" });
  await assert.rejects(run(["Another", "--repo", "clone"]), /no team to file .* --issue <key>/);
  assert.equal(listTickets(w.db).length, count, "a refusal files nothing");
});

test("a change that won't go through is tried again, spaced out, then given up and told to the lead", async () => {
  setup();
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake" });
  fake.add("ENG-1");
  fake.add("ENG-2");
  const a = createTicket(w.db, LEAD, { title: "A", repo: "clone" });
  const b = createTicket(w.db, LEAD, { title: "B", repo: "clone" });
  const lc = { db: w.db, home: w.home, actor: LEAD };
  await linkIssue(lc, a.id, "ENG-1");
  await linkIssue(lc, b.id, "ENG-2");
  await sync();
  fake.down = 100;
  relate(w.db, LEAD, a.id, b.id, "blocks");
  for (let i = 0; i < MAX_TRIES; i++) {
    await sync();
    setClock(nowMs() + 7 * 3_600_000);
  }
  assert.deepEqual(fake.related, []);
  const [m] = moves.list(w.db, {});
  assert.equal(m?.ended, "failed");
  assert.equal(m?.tries, MAX_TRIES);
  assert.equal(w.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'issue_sync_failed'").get()?.n, 1);
});

test("Linear: references, filing in a team's project and milestone, and In Review by the team's own state", async () => {
  assert.equal(linear.parse("eng-123"), "ENG-123");
  assert.equal(linear.parse("https://linear.app/acme/issue/ENG-123/login-fails"), "ENG-123");
  assert.equal(linear.parse("#123"), null);
  setSecret(w, "human:sam", "LINEAR_API_KEY", "lin_api_test");
  const sent: { query: string; variables: Record<string, unknown> }[] = [];
  const answers: unknown[] = [
    { teams: { nodes: [{ id: "team-1" }] } },
    { projects: { nodes: [{ id: "proj-1", projectMilestones: { nodes: [{ id: "ms-1", name: "Beta" }] } }] } },
    {
      issueCreate: {
        success: true,
        issue: {
          id: "i-1",
          identifier: "ENG-7",
          title: "T",
          url: "https://linear.app/acme/issue/ENG-7/t",
          state: { name: "Todo", type: "unstarted" },
          parent: null,
          children: { nodes: [] },
        },
      },
    },
    {
      issue: {
        id: "i-1",
        state: { name: "In Progress", type: "started" },
        team: {
          states: {
            nodes: [
              { id: "s-done", name: "Done", type: "completed", position: 4 },
              { id: "s-review", name: "In Review", type: "started", position: 3 },
              { id: "s-prog", name: "In Progress", type: "started", position: 2 },
            ],
          },
        },
      },
    },
    { issueUpdate: { success: true } },
  ];
  const real = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: { body: string; headers: Record<string, string> }) => {
    assert.equal(init.headers.authorization, "lin_api_test");
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ data: answers.shift() }), { status: 200 });
  }) as typeof fetch;
  try {
    const issue = await linear.create(w, { team: "ENG", project: "Sign-in", milestone: "Beta" }, { title: "T", description: "D" });
    assert.equal(issue.key, "ENG-7");
    assert.deepEqual(sent[2]?.variables.input, {
      teamId: "team-1",
      title: "T",
      description: "D",
      projectId: "proj-1",
      projectMilestoneId: "ms-1",
    });
    await linear.move(w, "ENG-7", "review");
    assert.deepEqual(sent[4]?.variables, { id: "i-1", state: "s-review" });
  } finally {
    globalThis.fetch = real;
  }
});
