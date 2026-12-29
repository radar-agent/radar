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
import shepherd from "../src/cli/commands/pr/shepherd.ts";
import type { Ctx } from "../src/cli/context.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { nowMs, setClock } from "../src/lib/time.ts";
import { addRepo } from "../src/pool/pool.ts";
import { createPr, prOpening, syncPrs } from "../src/prs/prs.ts";
import { ticketFacts } from "../src/resources/registry.ts";
import { setSecret } from "../src/secrets/vault.ts";
import { meetAcceptance, noteStory, setStory } from "../src/tasks/story.ts";
import { createStream } from "../src/tasks/streams.ts";
import { createTicket, getTicket, listTickets, relate, setStatus, type Ticket } from "../src/tasks/tickets.ts";
import * as moves from "../src/trackers/data/issue-moves.ts";
import { addTracker } from "../src/trackers/index.ts";
import {
  commentOn,
  createIssue,
  describeIssue,
  exemptIssue,
  internalOf,
  linkedContext,
  linkIssue,
  linksOf,
  setRepoTracker,
  setStreamTracker,
  unlinkIssue,
} from "../src/trackers/issues.ts";
import { linear } from "../src/trackers/linear/index.ts";
import { forgetTries, MAX_TRIES, syncTrackers } from "../src/trackers/sync.ts";
import type { IssueState } from "../src/trackers/tracker.ts";
import { FakeTracker } from "./fake-tracker.ts";
import { FakeGitHub, snap } from "./fakes.ts";
import { g, printed, type World, world } from "./helpers.ts";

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
  w.db.prepare("UPDATE tickets SET branch = ?, status = 'in_progress', claimed_by = 'w1' WHERE id = ?").run(branch, t.id);
  g(w.clone, "checkout", "-q", "-b", branch, "main");
  writeFileSync(join(w.clone, `${branch.replace(/\W/g, "-")}.txt`), `${title}\n`);
  g(w.clone, "add", ".");
  g(w.clone, "commit", "-qm", title);
  return getTicket(w.db, t.id) as Ticket;
};

/** The key of the first issue a ticket's work is for. */
const issueOf = (id: string) => linksOf(w.db, id).find((l) => l.role !== "context")?.key ?? null;

const sync = () => syncTrackers({ db: w.db, home: w.home, log: consoleLogger("t", "off") });
const ctx = (actor = LEAD): Ctx => ({ db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off"), actor });

test("a ticket's PR names its issue in its title and closes it in its body; an issue with children is only named", async () => {
  const { repo, gh, c } = setup();
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake", team: "ENG" });
  fake.add("ENG-123", { title: "Login fails on 502" });
  const t = ready("Retry login on 502", "radar/login-retry");
  await linkIssue({ db: w.db, home: w.home, actor: LEAD }, t.id, "https://tracker.example/issue/eng-123");
  assert.equal(issueOf(t.id), "ENG-123", "a link is read as the issue's key");
  assert.deepEqual(ticketFacts(w, getTicket(w.db, t.id) as Ticket), [
    { label: "Issue", text: "ENG-123 Login fails on 502 (work-item; its work finishes it)", url: "https://tracker.example/issue/ENG-123" },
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

test("handing Radar a PR that names no issue, in a repo that requires one, says so while there's time to file it", async () => {
  const { gh, c } = setup();
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake", team: "ENG", required: true });
  gh.set(snap(1, { title: "Bump the parser" }));
  gh.set(snap(2, { title: "ENG-7: Bump the lexer" }));
  gh.set(snap(3, { title: "Bump the printer" }));
  syncPrs({ ...c, cfg: { ...c.cfg, prShepherd: "off" } });
  const turn = async (which: string[]) => (await printed(() => shepherd.run(ctx() as never, parse(which)))).text;
  assert.match(
    await turn(["on", "acme/app#1", "acme/app#2"]),
    /acme\/app#1 names no Fake issue, and its repo requires one\. .* before its first round/,
  );
  assert.doesNotMatch(await turn(["on", "acme/app#2"]), /issue/);
  await turn(["off", "--all"]);
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake", team: "ENG", required: false });
  assert.doesNotMatch(await turn(["on", "--all"]), /issue/, "a repo that doesn't require issues is left alone");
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
  // Both tickets finish ENG-1 and the PR carries both: it closes ENG-1.
  unlinkIssue(w.db, LEAD, b.id, "ENG-2");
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
  assert.equal(issueOf(linked.id), "ENG-5");

  const filed = await run(["Refresh tokens quietly", "--repo", "clone", "--brief", "Refresh before expiry.", "--blocked-by", linked.id]);
  assert.equal(issueOf(filed.id), "ENG-200");
  assert.deepEqual(fake.created, [
    {
      team: "ENG",
      project: "Sign-in",
      milestone: "Beta",
      labels: [],
      optional: ["Feature"],
      title: "Refresh tokens quietly",
      description: "Refresh before expiry.\n\n<details>\n<summary>Agent notes</summary>\n\nRefresh before expiry.\n\n</details>",
    },
  ]);
  await sync();
  assert.deepEqual(fake.related, ["ENG-5 blocks ENG-200"], "the blocker's issue blocks the new one");

  const internal = await run(["Tune Radar's checkout steps", "--repo", "clone", "--internal", "Radar's own setup"]);
  assert.equal(internalOf(w.db, internal.id)?.why, "Radar's own setup");

  const proposal = await run(["A worker's idea", "--repo", "clone"], "agent:worker-rd-aaaaaa");
  assert.equal(issueOf(proposal.id), null, "a worker's proposal waits for its lead");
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

test("tickets that share an issue: only the last open one's PR closes it; a ticket links several records, each named by its role", async () => {
  const { repo } = setup();
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake" });
  fake.add("ENG-9", { title: "Export the audit trail" });
  fake.add("CX-12", { title: "Acme can't export its audit trail" });
  fake.add("ENG-3", { title: "An earlier export bug" });
  const lc = { db: w.db, home: w.home, actor: LEAD };
  const a = createTicket(w.db, LEAD, { title: "Export: the query", repo: "clone" });
  const b = createTicket(w.db, LEAD, { title: "Export: the page", repo: "clone" });
  await linkIssue(lc, a.id, "ENG-9");
  await linkIssue(lc, b.id, "ENG-9");
  await linkIssue(lc, a.id, "CX-12", { kind: "case", role: "part-of" });
  await linkIssue(lc, a.id, "ENG-3", { role: "context" });
  const o = { db: w.db, cfg: w.cfg, repo, head: "radar/export-query", title: "Export the query", body: "How." };
  assert.deepEqual(
    prOpening({ ...o, tickets: [getTicket(w.db, a.id) as Ticket] }),
    { title: "ENG-9: Export the query", body: "How.\n\nPart of ENG-9\nPart of CX-12" },
    "ENG-9 stays open while the other ticket finishing it is open; the case is named; the context isn't",
  );
  setStatus(w.db, LEAD, b.id, "done", { why: "merged" } as never);
  assert.deepEqual(prOpening({ ...o, tickets: [getTicket(w.db, a.id) as Ticket] }), {
    title: "ENG-9: Export the query",
    body: "How.\n\nCloses ENG-9\nPart of CX-12",
  });
  assert.deepEqual(
    ticketFacts(w, getTicket(w.db, a.id) as Ticket).map((f) => `${f.label}: ${f.text}`),
    [
      "Issue: ENG-9 Export the audit trail (work-item; its work finishes it)",
      "Issue: CX-12 Acme can't export its audit trail (case; its work is part of it)",
      "Linked: ENG-3 An earlier export bug (work-item; context)",
    ],
  );
});

test("a stream's issues go in its own project and milestone with its labels, laid out as a summary, its requirements and Agent notes", async () => {
  setup();
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake", team: "ENG", project: "Platform", labels: ["radar"] });
  createStream(w.db, LEAD, 4, "inventory", { match: { titles: ["^Inventory"] } });
  setStreamTracker(w.db, LEAD, "inventory", { project: "Inventory Ownership", milestone: "Beta", labels: ["ownership"] });
  const lc = { db: w.db, home: w.home, actor: LEAD };
  const t = createTicket(w.db, LEAD, {
    title: "Inventory: owners move with their stock",
    repo: "clone",
    brief: "Change Owner moves stock to its new owner.\n\nWhere to look: the work order's apply step.",
    acceptance: ["The invoice goes to the customer", "Undo moves it back"],
  });
  await createIssue(lc, t.id, { summary: "Moving stock to a new owner keeps who owns it right." });
  const [filed] = fake.created;
  assert.equal(filed?.project, "Inventory Ownership");
  assert.equal(filed?.milestone, "Beta");
  assert.deepEqual(filed?.labels, ["radar", "ownership"]);
  assert.equal(
    filed?.description,
    [
      "Moving stock to a new owner keeps who owns it right.",
      "## Requirements\n\n- [ ] The invoice goes to the customer\n- [ ] Undo moves it back",
      "<details>\n<summary>Agent notes</summary>\n\nChange Owner moves stock to its new owner.\n\nWhere to look: the work order's apply step.\n\n</details>",
    ].join("\n\n"),
  );
  await assert.rejects(createIssue(lc, t.id), /already has ENG-200/, "no second issue for work that finishes one");

  // A brief that names Radar's ids is left out of the issue; the rest goes.
  const u = createTicket(w.db, LEAD, { title: "Platform: retry the export", repo: "clone", brief: `Like ${t.id}, for exports.` });
  await createIssue(lc, u.id, { summary: "Exports retry once when the database is busy." });
  assert.equal(fake.created[1]?.description, "Exports retry once when the database is busy.");
  assert.equal(fake.created[1]?.project, "Platform", "outside the stream, the repo's project");
});

test("an issue Radar filed, replaced by one the lead links, is marked a duplicate of it", async () => {
  setup();
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake", team: "ENG" });
  await sync();
  fake.add("ENG-45", { title: "Archived projects in the search results" });
  const lc = { db: w.db, home: w.home, actor: LEAD };
  const t = createTicket(w.db, LEAD, { title: "Archived projects in the search results", repo: "clone", brief: "List them." });
  await createIssue(lc, t.id);
  await linkIssue(lc, t.id, "ENG-45");
  assert.deepEqual(
    linksOf(w.db, t.id).map((l) => l.key),
    ["ENG-45"],
  );
  await sync();
  assert.deepEqual(fake.duplicates, ["ENG-200 of ENG-45"]);
  assert.equal(fake.issues.get("ENG-200")?.state, "cancelled");
});

test("an issue Radar filed tells its ticket's story: rewritten as the story changes, each note a comment, a person's edit left alone", async () => {
  setup();
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake", team: "ENG" });
  await sync();
  const lc = { db: w.db, home: w.home, actor: LEAD };
  const t = createTicket(w.db, LEAD, {
    title: "Exports retry when the database is busy",
    repo: "clone",
    brief: "Retry the export job once on SQLITE_BUSY.",
    acceptance: ["A busy export retries once"],
  });
  setStory(w.db, LEAD, t.id, { summary: "Busy exports retry once.", why: "Month-end exports fail." });
  await createIssue(lc, t.id);
  assert.match(
    fake.issues.get("ENG-200")?.description ?? "",
    /^Busy exports retry once\.\n\n## Why\n\nMonth-end exports fail\.\n\n## Requirements\n\n- \[ \] A busy export retries once/,
  );

  // Three changes and two notes: one rewrite, from the story as it is then, and a comment for each note.
  setStory(w.db, "agent:worker-x", t.id, { cause: "A lock held across the whole batch." });
  setStory(w.db, "agent:worker-x", t.id, { approach: "Retry in the queue, so a retry can't send twice." });
  noteStory(w.db, "agent:worker-x", t.id, "Reproduced with two concurrent exports.");
  meetAcceptance(w.db, "agent:worker-x", t.id, 1, "the new test passes");
  await sync();
  assert.deepEqual(fake.updated, ["ENG-200"]);
  const now = fake.issues.get("ENG-200")?.description ?? "";
  assert.match(now, /## Approach\n\nRetry in the queue[\s\S]*## Root cause\n\nA lock held[\s\S]*- \[x\] A busy export retries once/);
  assert.match(now, /<summary>Agent notes<\/summary>\n\nRetry the export job once on SQLITE_BUSY\./);
  assert.deepEqual(fake.commented, [
    "ENG-200: Reproduced with two concurrent exports.",
    "ENG-200: Met: A busy export retries once\n\nthe new test passes",
  ]);

  // A person edits the description: Radar leaves it to them from then on, until --force.
  (fake.issues.get("ENG-200") as { description: string }).description = "Sam's own words.";
  setStory(w.db, LEAD, t.id, { risk: "A retry could send twice: guarded by an idempotency key." });
  await sync();
  assert.equal(fake.issues.get("ENG-200")?.description, "Sam's own words.");
  assert.equal(w.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'issue_description_kept'").get()?.n, 1);
  setStory(w.db, LEAD, t.id, { scope: "The export job only." });
  await sync();
  assert.deepEqual(fake.updated, ["ENG-200"], "nothing more is written over a person's edit");
  assert.equal(await describeIssue(lc, t.id, "ENG-200", { force: true }), "written");
  assert.match(fake.issues.get("ENG-200")?.description ?? "", /## Scope\n\nThe export job only\./);

  // An issue a person filed and linked only gets comments: its description is theirs.
  fake.add("ENG-7", { title: "Imports are slow", description: "From the support call." });
  const u = createTicket(w.db, LEAD, { title: "Imports are slow", repo: "clone" });
  await linkIssue(lc, u.id, "ENG-7");
  setStory(w.db, LEAD, u.id, { why: "Imports take minutes." });
  noteStory(w.db, LEAD, u.id, "Profiled: the time is in the CSV parse.");
  await sync();
  assert.equal(fake.issues.get("ENG-7")?.description, "From the support call.");
  assert.equal(fake.commented.at(-1), "ENG-7: Profiled: the time is in the CSV parse.");
});

test("a repo whose tracker moves its own issues: Radar moves none as PRs open and merge", async () => {
  const { repo, gh, c } = setup();
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake", team: "ENG", moves: "tracker" });
  await sync();
  fake.add("ENG-7");
  const t = ready("Retry login on 502", "radar/login-retry");
  await linkIssue({ db: w.db, home: w.home, actor: LEAD }, t.id, "ENG-7");
  const r = createPr(c, "agent:worker-x", {
    ticket: getTicket(w.db, t.id) as Ticket,
    repo,
    cwd: w.clone,
    title: "Retry",
    body: "Why.",
    draft: false,
  });
  assert.match((gh.created[0] as { body: string }).body, /Closes ENG-7/, "the PR still names it, for the tracker's own integration");
  await sync();
  gh.set(snap(Number(r.key.split("#")[1]), { state: "MERGED", headRef: "radar/login-retry" }));
  syncPrs({ ...c, home: w.home });
  await sync();
  assert.deepEqual(fake.moved, []);
});

test("a parent whose children's workflow records deploys waits for them to be deployed, not done", async () => {
  setup();
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake", team: "ENG" });
  await sync();
  fake.deploys = true;
  fake.add("CX-1", { title: "A customer's request" });
  fake.add("ENG-1", { parent: "CX-1", state: "done" });
  fake.add("ENG-2", { parent: "CX-1", state: "deployed" });
  moves.insert(w.db, { tracker: "fake", key: "CX-1", action: "settle", why: "test", next_at: nowMs(), created_at: nowMs() });
  await sync();
  assert.equal(fake.issues.get("CX-1")?.state, "open", "ENG-1 is merged but not deployed");
  (fake.issues.get("ENG-1") as { state: IssueState }).state = "deployed";
  setClock(nowMs() + 61 * 60_000);
  await sync();
  assert.equal(fake.issues.get("CX-1")?.state, "done");
});

test("a worker reads its ticket's linked records in its prompt, and comments on them only", async () => {
  setup();
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake" });
  fake.add("ENG-9", { title: "Export the audit trail", description: "Auditors need the trail as CSV." });
  fake.add("ENG-10", { title: "Someone else's work" });
  const lc = { db: w.db, home: w.home, actor: LEAD };
  const t = createTicket(w.db, LEAD, { title: "Export: the query", repo: "clone" });
  const other = createTicket(w.db, LEAD, { title: "Other", repo: "clone" });
  await linkIssue(lc, t.id, "ENG-9");
  await linkIssue(lc, other.id, "ENG-10");
  const text = linkedContext(w.db, t.id) ?? "";
  assert.match(text, /\*\*ENG-9\*\* Export the audit trail \(work-item; its work finishes it\)/);
  assert.match(text, /> Auditors need the trail as CSV\./);

  const worker = { db: w.db, home: w.home, actor: `agent:worker-${t.id}` };
  await commentOn(worker, "eng-9", "The query is in; the page is next.", { ownTicket: t.id });
  assert.deepEqual(fake.commented, ["ENG-9: The query is in; the page is next."]);
  await assert.rejects(commentOn(worker, "ENG-10", "Hello.", { ownTicket: t.id }), /isn't linked to your ticket/);
  await assert.rejects(commentOn(worker, "ENG-9", `Same as ${other.id}.`, { ownTicket: t.id }), /Radar's internal ids/);
  assert.equal(fake.commented.length, 1);
});

test("Linear: references, filing in a team's project and milestone, In Review by the team's own state, and a description rewritten", async () => {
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
          description: "D",
          state: { name: "Todo", type: "unstarted" },
          team: { id: "team-1", states: { nodes: [{ name: "Todo" }, { name: "Done" }] } },
          parent: null,
          children: { nodes: [] },
          comments: { nodes: [] },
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
    { issue: { id: "i-1" } },
    {
      issueUpdate: {
        success: true,
        issue: {
          id: "i-1",
          identifier: "ENG-7",
          title: "T",
          url: "https://linear.app/acme/issue/ENG-7/t",
          description: "The story, as Linear keeps it",
          state: { name: "In Review", type: "started" },
          team: { id: "team-1", states: { nodes: [] } },
          parent: null,
          children: { nodes: [] },
          comments: { nodes: [] },
        },
      },
    },
  ];
  const real = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: { body: string; headers: Record<string, string> }) => {
    assert.equal(init.headers.authorization, "lin_api_test");
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ data: answers.shift() }), { status: 200 });
  }) as typeof fetch;
  try {
    const issue = await linear.create(
      w,
      { team: "ENG", project: "Sign-in", milestone: "Beta", labels: [], optional: [] },
      { title: "T", description: "D" },
    );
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
    const after = await linear.update?.(w, "ENG-7", { description: "The story" });
    assert.deepEqual(sent[6]?.variables, { id: "i-1", description: "The story" });
    assert.equal(after?.description, "The story, as Linear keeps it", "what Linear holds after, read back");
  } finally {
    globalThis.fetch = real;
  }
});
