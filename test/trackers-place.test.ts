// Where each issue sits in its tracker (src/trackers/place.ts, docs/plans/customer-requests.md steps 2 and 3): a
// ticket's project from its own place, its parent's, its stream's, its source's or its repo's; a release label's
// milestone; type labels; epics filed once a child is; issues moved as their place changes, never back from where a
// person put them; the backfill; a customer's case filed in its own team with its work under it.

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
import { createPr, syncPrs } from "../src/prs/prs.ts";
import { applyPlan, filePlanPass } from "../src/tasks/planpass.ts";
import { createStream, getStream } from "../src/tasks/streams.ts";
import { createTicket, getTicket, listTickets, relate, type Ticket, unrelate } from "../src/tasks/tickets.ts";
import { TRACKER_COMMANDS } from "../src/trackers/cli.ts";
import { addTracker } from "../src/trackers/index.ts";
import {
  createIssue,
  exemptIssue,
  linkIssue,
  linksOf,
  placeFor,
  setRepoTracker,
  setStreamTracker,
  setTicketPlace,
} from "../src/trackers/issues.ts";
import { resolvePlace } from "../src/trackers/place.ts";
import { forgetTries, syncTrackers } from "../src/trackers/sync.ts";
import { FakeTracker } from "./fake-tracker.ts";
import { FakeGitHub, snap } from "./fakes.ts";
import { g, type World, world } from "./helpers.ts";

let w: World;
let fake: FakeTracker;
let untrack: () => void;
const LEAD = "agent:lead";
const PERSON = "human:sam";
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

const lc = () => ({ db: w.db, home: w.home, actor: LEAD });
const sync = () => syncTrackers({ db: w.db, home: w.home, log: consoleLogger("t", "off") });
const ctx = (actor = LEAD): Ctx => ({ db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off"), actor });
const issueOf = (id: string) => linksOf(w.db, id).find((l) => l.role !== "context")?.key ?? null;
const command = (name: string) =>
  TRACKER_COMMANDS.find((c) => c.name === name) as { run: (c: Ctx, a: ReturnType<typeof parse>) => Promise<number> };
/** Runs a command and returns what it printed. */
async function said(name: string, argv: string[], actor = LEAD): Promise<string> {
  const out: string[] = [];
  const write = process.stdout.write;
  process.stdout.write = ((s: string) => {
    out.push(String(s));
    return true;
  }) as typeof process.stdout.write;
  try {
    await command(name).run(ctx(actor), parse(argv));
  } finally {
    process.stdout.write = write;
  }
  return out.join("");
}
const filedTicket = async (argv: string[], actor = LEAD): Promise<Ticket> => {
  const before = new Set(listTickets(w.db).map((t) => t.id));
  await (newCommand as { run: (c: Ctx, a: ReturnType<typeof parse>) => Promise<number> }).run(ctx(actor), parse(argv));
  return listTickets(w.db).find((t) => !before.has(t.id)) as Ticket;
};

test("a ticket's project comes from its own place, then its parent's, its stream's, the work it came from, its repo's", () => {
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const row = setRepoTracker(w.db, LEAD, "clone", { tracker: "fake", team: "ENG", project: "Payments", labels: ["Repo: App"] });
  const plain = createTicket(w.db, LEAD, { title: "Fix the export", repo: "clone", type: "bug" });
  assert.deepEqual(resolvePlace(w.db, plain, row), {
    place: { team: "ENG", project: "Payments", milestone: null, labels: ["Repo: App"], optional: ["Bug"] },
    from: "repo clone",
  });

  const source = createTicket(w.db, LEAD, { title: "Look into slow exports", repo: "clone" });
  setTicketPlace(w.db, LEAD, source.id, { project: "Exports" });
  const found = createTicket(w.db, LEAD, { title: "Cache the export query", repo: "clone", discoveredFrom: source.id });
  assert.equal(placeFor(w.db, found, row).project, "Exports", "work found from other work sits with it");

  createStream(w.db, LEAD, 4, "billing", { match: { titles: ["^Billing"] } });
  setStreamTracker(w.db, LEAD, "billing", { project: "Invoicing", milestone: "Beta", labels: ["Theme: Billing"] });
  const streamed = createTicket(w.db, LEAD, { title: "Billing: invoices by email", repo: "clone", discoveredFrom: source.id });
  assert.equal(placeFor(w.db, streamed, row).project, "Invoicing", "the stream's over the source's");

  const epic = createTicket(w.db, LEAD, { title: "Billing: credit notes", type: "epic", status: "backlog" });
  setTicketPlace(w.db, LEAD, epic.id, { project: "Credit Notes", labels: ["Theme: Credit"] });
  const child = createTicket(w.db, LEAD, {
    title: "Billing: show a credit note",
    repo: "clone",
    parent: epic.id,
    labels: ["release:Invoices live"],
  });
  const p = resolvePlace(w.db, child, row);
  assert.equal(p.place.project, "Credit Notes", "the parent's over the stream's");
  assert.equal(p.place.milestone, "Invoices live", "a release label is a milestone of that project");
  assert.deepEqual(p.place.labels, ["Repo: App", "Theme: Billing", "Theme: Credit"], "labels add up");
  assert.match(String(p.from), /its parent's/);

  setTicketPlace(w.db, LEAD, child.id, { project: "Special", milestone: "One" });
  assert.deepEqual(
    [placeFor(w.db, getTicket(w.db, child.id) as Ticket, row).project, placeFor(w.db, child, row).milestone],
    ["Special", "One"],
  );
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake", typeLabels: { bug: "" } });
  assert.deepEqual(
    placeFor(w.db, plain, setRepoTracker(w.db, LEAD, "clone", { tracker: "fake" })).optional,
    [],
    "bug= gives bugs no label",
  );
});

test("an epic gets its issue once a child has one; its children sit under it and move when its place does; a person's move stays", async () => {
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake", team: "ENG", required: true });
  await sync();
  const epic = createTicket(w.db, LEAD, { title: "Invoices and receipts", type: "epic", status: "backlog" });
  const a = createTicket(w.db, LEAD, { title: "Show the invoice total", repo: "clone", parent: epic.id });
  const b = createTicket(w.db, LEAD, { title: "Email the invoice", repo: "clone", parent: epic.id, blockedBy: [a.id] });
  setClock(nowMs() + 6 * 60_000);
  await sync();
  assert.ok(issueOf(a.id) && issueOf(b.id), "the work's issues are filed");
  await sync();
  const epicKey = issueOf(epic.id) as string;
  assert.ok(epicKey, "then the epic's, since its children have theirs");
  assert.equal(linksOf(w.db, epic.id)[0]?.kind, "work-item");
  await sync();
  assert.equal(fake.issues.get(issueOf(a.id) as string)?.parent, epicKey, "the children sit under it");
  assert.ok(fake.related.includes(`${issueOf(a.id)} blocks ${issueOf(b.id)}`));

  setTicketPlace(w.db, LEAD, epic.id, { project: "Invoicing", milestone: "Invoices live" });
  await sync();
  for (const id of [epic.id, a.id, b.id]) {
    const i = fake.issues.get(issueOf(id) as string);
    assert.deepEqual([i?.project, i?.milestone], ["Invoicing", "Invoices live"], `${id} follows the epic's place`);
  }

  // An epic that names its issue already is left to be linked, not filed again.
  fake.add("ENG-90", { title: "Receipts" });
  const named = createTicket(w.db, LEAD, { title: "Receipts (ENG-90)", type: "epic", status: "backlog" });
  const c = createTicket(w.db, LEAD, { title: "List receipts", repo: "clone", parent: named.id });
  setClock(nowMs() + 6 * 60_000);
  await sync();
  await sync();
  assert.ok(issueOf(c.id));
  assert.equal(issueOf(named.id), null, "it names ENG-90: the lead links it");

  // A person moves one issue elsewhere in the tracker: Radar leaves it there when the place changes again.
  const moved = fake.issues.get(issueOf(b.id) as string) as { project: string | null };
  moved.project = "Their own";
  setTicketPlace(w.db, LEAD, epic.id, { project: "Payments", milestone: "" });
  await sync();
  assert.equal(fake.issues.get(issueOf(a.id) as string)?.project, "Payments");
  assert.equal(fake.issues.get(issueOf(b.id) as string)?.project, "Their own", "a person's move stays");
});

test("work that blocks or waits on work with an issue gets one, so the tracker shows the block; unblocking takes it away", async () => {
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake", team: "ENG" });
  await sync();
  fake.add("ENG-1", { title: "Ship invoice totals" });
  const a = createTicket(w.db, LEAD, { title: "Ship invoice totals", repo: "clone" });
  await linkIssue(lc(), a.id, "ENG-1");
  const research = createTicket(w.db, LEAD, {
    title: "Find how totals are rounded today",
    brief: "Read the totals code and say how it rounds.",
  });
  const after = createTicket(w.db, LEAD, { title: "Show totals on the invoice page", repo: "clone" });
  const loose = createTicket(w.db, LEAD, { title: "Tidy the invoice page", repo: "clone" });
  const proposal = createTicket(w.db, "agent:w1", { title: "Cache the totals", repo: "clone", status: "backlog", labels: ["proposed"] });
  const internalWork = createTicket(w.db, LEAD, { title: "Fix the totals fixture", repo: "clone" });
  exemptIssue(w.db, LEAD, internalWork.id, "test fixture only");
  relate(w.db, LEAD, research.id, a.id, "blocks");
  relate(w.db, LEAD, a.id, after.id, "blocks");
  relate(w.db, LEAD, proposal.id, a.id, "blocks");
  relate(w.db, LEAD, internalWork.id, a.id, "blocks");
  setClock(nowMs() + 6 * 60_000);
  await sync();
  await sync();
  const r = issueOf(research.id) as string;
  const x = issueOf(after.id) as string;
  assert.ok(r, "research with no repo files in the tracker of the work it holds up");
  assert.ok(x, "work waiting on it files too");
  assert.equal(issueOf(loose.id), null, "work in no block, in a repo that doesn't require issues, files none");
  assert.equal(issueOf(proposal.id), null, "a proposal files none until it's queued");
  assert.equal(issueOf(internalWork.id), null, "exempt work files none");
  assert.ok(fake.related.includes(`${r} blocks ENG-1`), "ENG-1 shows as blocked");
  assert.ok(fake.related.includes(`ENG-1 blocks ${x}`));

  unrelate(w.db, LEAD, research.id, a.id, "blocks");
  await sync();
  assert.deepEqual(fake.unblocked, [`${r} blocks ENG-1`], "unblocking takes the block off the issues");
  assert.ok(!fake.related.includes(`${r} blocks ENG-1`));
});

test("radar tracker place: a dry run says what would move and what has no home; the run moves them and mirrors relations", async () => {
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake", team: "ENG" });
  await sync();
  const a = createTicket(w.db, LEAD, { title: "Billing: invoices by email", repo: "clone" });
  const b = createTicket(w.db, LEAD, { title: "Tidy the logs", repo: "clone" });
  await createIssue(lc(), a.id);
  await createIssue(lc(), b.id);
  relate(w.db, LEAD, a.id, b.id, "related");
  createStream(w.db, LEAD, 4, "billing", { match: { titles: ["^Billing"] } });
  assert.ok(getStream(w.db, "billing"));
  setStreamTracker(w.db, LEAD, "billing", { project: "Invoicing" });
  fake.issues.clear();
  fake.add(issueOf(a.id) as string);
  fake.add(issueOf(b.id) as string);

  const dry = await said("tracker place", ["--all", "--dry-run"]);
  assert.match(dry, /Would change 2 issue\(s\)/);
  assert.match(dry, new RegExp(`${issueOf(a.id)} {2}project → Invoicing \\(from stream billing\\)`));
  assert.match(dry, /No project names these[\s\S]*Tidy the logs/);
  assert.equal(fake.issues.get(issueOf(a.id) as string)?.project, null, "a dry run changes nothing");
  assert.deepEqual(fake.placed, []);

  await said("tracker place", ["--all"]);
  assert.equal(fake.issues.get(issueOf(a.id) as string)?.project, "Invoicing");
  await sync();
  assert.ok(
    fake.related.some((r) => r.endsWith("related") || r.includes(" related ")),
    "the relation is mirrored",
  );
  await assert.rejects(said("tracker place", ["--all"], "agent:worker-rd-aaaaaa"), /lead/);
});

test("only the person makes a project; the lead is told to ask", async () => {
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake", team: "ENG" });
  await assert.rejects(said("tracker project", ["Credit Notes", "--team", "ENG"]), /the person's call: ask them/);
  assert.match(await said("tracker project", ["Credit Notes", "--team", "ENG"], PERSON), /made Credit Notes/);
  assert.deepEqual(fake.madeProjects, ["Credit Notes in ENG"]);
});

test("a customer's case files in its own team; its work files under it in the repo's team, sits in its project, and settles it", async () => {
  const repo = addRepo(w.pc, { path: w.clone, pool_size: 1 });
  setRepoTracker(w.db, LEAD, "clone", { tracker: "fake", team: "ENG", moves: "tracker", required: true });
  await sync();
  const theCase = await filedTicket([
    "Customers can export their audit trail",
    "--type",
    "epic",
    "--backlog",
    "--why",
    "its work is its children",
    "--brief",
    "A customer asked to export the audit trail as CSV for their auditors.",
    "--issue-team",
    "CX",
    "--issue-project",
    "Customer requests",
  ]);
  const caseKey = issueOf(theCase.id) as string;
  assert.match(caseKey, /^CX-/, "filed in the case team");
  assert.equal(linksOf(w.db, theCase.id)[0]?.kind, "case");

  const work = await filedTicket([
    "Export the audit trail as CSV",
    "--repo",
    "clone",
    "--parent",
    theCase.id,
    "--brief",
    "Add a CSV export to the audit page.",
  ]);
  const workKey = issueOf(work.id) as string;
  assert.match(workKey, /^ENG-/, "its work files in the repo's team");
  assert.equal(fake.issues.get(workKey)?.project, "Customer requests", "in the case's project");
  await sync();
  assert.equal(fake.issues.get(workKey)?.parent, caseKey, "under the case");

  // The tracker closes the work's issue itself when its PR merges; Radar then closes the case.
  const branch = "radar/audit-csv";
  w.db.prepare("UPDATE tickets SET branch = ?, status = 'in_progress', claimed_by = 'w1' WHERE id = ?").run(branch, work.id);
  g(w.clone, "checkout", "-q", "-b", branch, "main");
  writeFileSync(join(w.clone, "audit.txt"), "csv\n");
  g(w.clone, "add", ".");
  g(w.clone, "commit", "-qm", "csv");
  const gh = new FakeGitHub();
  const c = {
    db: w.db,
    home: w.home,
    cfg: { ...w.cfg, prPowers: "push-reply" as const },
    log: consoleLogger("t", "off"),
    gh,
    slugOf: () => "acme/app",
  };
  const r = createPr(c, "agent:worker-x", {
    ticket: getTicket(w.db, work.id) as Ticket,
    repo,
    cwd: w.clone,
    title: "CSV",
    body: "Why.",
    draft: false,
  });
  await sync();
  gh.set(snap(Number(r.key.split("#")[1]), { state: "MERGED", headRef: branch }));
  syncPrs({ ...c, home: w.home });
  await sync();
  (fake.issues.get(workKey) as { state: string }).state = "done";
  setClock(nowMs() + 11 * 60_000);
  await sync();
  assert.equal(fake.issues.get(caseKey)?.state, "done", "the case closes once its work has");
});

test("a plan pass's items that roll out together share a release, and so a milestone", () => {
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const row = setRepoTracker(w.db, LEAD, "clone", { tracker: "fake", team: "ENG" });
  createStream(w.db, LEAD, 4, "billing", { match: { titles: ["^Billing"], repos: ["clone"] } });
  setStreamTracker(w.db, LEAD, "billing", { project: "Invoicing" });
  const pass = filePlanPass(w.db, getStream(w.db, "billing"), "k");
  const plan = {
    why: "invoices first",
    batch: [
      {
        key: "a",
        title: "Billing: show the invoice total",
        brief: "Show the total on the invoice page.",
        repo: "clone",
        release: "Invoices live",
      },
      {
        key: "b",
        title: "Billing: email an invoice",
        brief: "Let a user email an invoice to its customer.",
        repo: "clone",
        after: ["a"],
        release: "Invoices live",
      },
    ],
  };
  const { created } = applyPlan(w.db, pass, `\`\`\`json\n${JSON.stringify(plan)}\n\`\`\``, "k");
  for (const id of created) {
    const t = getTicket(w.db, id) as Ticket;
    assert.ok(t.labels.includes("release:Invoices live"));
    assert.deepEqual([placeFor(w.db, t, row).project, placeFor(w.db, t, row).milestone], ["Invoicing", "Invoices live"]);
  }
});
