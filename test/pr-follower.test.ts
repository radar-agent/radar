// The PR follower: which checks count as failing (the newest run, checks the person leaves red, failures past the
// first 100), what a finding that survives two rounds becomes, threads a bot answers after Radar, and reminding the
// lead of decisions it has left waiting.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import type { PrSnap } from "../src/forge/forge.ts";
import { checksOf } from "../src/forge/github/github.ts";
import { answerAsk, createAsk, listAsks } from "../src/inbox/asks.ts";
import { PENDING_MS, REMIND_EVERY_MS, remindLead } from "../src/lead/pending.ts";
import { leadEvents } from "../src/lead/wake.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { advanceClock, nowMs, setClock } from "../src/lib/time.ts";
import { decide } from "../src/policy/policy.ts";
import { addRepo, updateRepo } from "../src/pool/pool.ts";
import { getRepo, ignoresCheck } from "../src/pool/repos.ts";
import { dispose, getPr, prStage, prStatus, rerunFailed, setShepherd, syncPrs, workItems } from "../src/prs/prs.ts";
import { loadRole } from "../src/roles/roles.ts";
import { claim, createTicket, getTicket, release } from "../src/tasks/tickets.ts";
import { FakeGitHub, snap } from "./fakes.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => {
  setClock(Temporal.Instant.from("2026-12-09T12:00:00Z").epochMilliseconds);
  w = world();
});
afterEach(() => w.cleanup());

const setup = () => {
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const gh = new FakeGitHub();
  const c = {
    db: w.db,
    home: w.home,
    cfg: { ...w.cfg, prPowers: "push-reply" as const },
    log: consoleLogger("t", "off"),
    gh,
    slugOf: () => "acme/app",
  };
  return { gh, c };
};
/** A worker runs the ticket and hands it back: that, and only that, is a round. */
const runRound = (id: string) => {
  const { epoch } = claim(w.db, "conductor", id, "w", 60_000);
  release(w.db, `agent:worker-${id}`, id, epoch, { to: "done" });
};
const fail = (name: string) => ({ name, state: "fail" as const, url: null });
const status = (n: number) => prStatus(getPr(w.db, `acme/app#${n}`) as never);

// ------------------------------------------------------------------------------------------------- which checks fail
const run = (name: string, conclusion: string | null, startedAt: string | null, s = "COMPLETED") => ({
  __typename: "CheckRun",
  name,
  status: s,
  conclusion,
  startedAt,
  detailsUrl: `https://github.com/acme/app/actions/runs/1/job/${startedAt}`,
});

test("checksOf: the newest run of each check decides (a re-run on the same commit passed)", () => {
  const state = (nodes: object[]) => checksOf(nodes).map((c) => `${c.name}:${c.state}`);
  assert.deepEqual(
    state([run("integration", "FAILURE", "2026-12-04T07:59:00Z"), run("integration", "SUCCESS", "2026-12-04T08:03:00Z")]),
    ["integration:pass"],
    "a failure a later run passed isn't a failure",
  );
  assert.deepEqual(
    state([run("e2e", "SUCCESS", "2026-12-04T07:59:00Z"), run("e2e", "FAILURE", "2026-12-04T08:03:00Z")]),
    ["e2e:fail"],
    "a pass a later run failed is a failure",
  );
  assert.deepEqual(
    state([run("e2e", "FAILURE", "2026-12-04T07:59:00Z"), run("e2e", null, null, "QUEUED")]),
    ["e2e:pending"],
    "a re-run still queued is the newest: the check is pending",
  );
  assert.deepEqual(
    state([run("e2e", "SUCCESS", "2026-12-04T07:59:00Z"), run("e2e", "CANCELLED", "2026-12-04T08:03:00Z")]),
    ["e2e:pending"],
    "a check whose newest run was cancelled never reads green",
  );
  assert.deepEqual(
    checksOf([
      { __typename: "StatusContext", context: "ci/legacy", state: "FAILURE", targetUrl: null, createdAt: "2026-12-04T07:00:00Z" },
      { __typename: "StatusContext", context: "ci/legacy", state: "SUCCESS", targetUrl: null, createdAt: "2026-12-04T07:05:00Z" },
    ]).map((c) => c.state),
    ["pass"],
    "statuses too, by when they were set",
  );
});

test("radar pr rerun re-runs a failure past the first 100 checks: every failed run on the head", () => {
  const { gh, c } = setup();
  const p = { ...snap(5, { headSha: "h5", checks: [{ name: "lint", state: "pass", url: null }] }), rollup: "FAILURE", moreChecks: true };
  gh.set(p as PrSnap);
  gh.failedRuns.set("h5", ["4711"]);
  syncPrs(c);
  assert.match(
    status(5)
      ?.items.map((i) => i.key)
      .join() ?? "",
    /check:\*:h5/,
    "the failure shows, though not which check",
  );
  const runs = rerunFailed(c, "agent:worker-x", getPr(w.db, "acme/app#5") as never);
  assert.deepEqual(runs, ["4711"]);
});

test("a check the person leaves red (the repo's ignore_checks) starts no round, and a PR red only on it reads green", () => {
  const { gh, c } = setup();
  updateRepo(w.pc, "clone", { ignore_checks: ["nightly-audit", "Deploy / *"] });
  assert.ok(ignoresCheck(getRepo(w.db, "clone"), "deploy / staging"), "a * matches anything, case ignored");
  assert.ok(!ignoresCheck(getRepo(w.db, "clone"), "nightly-audit-2"), "a name matches whole");
  gh.set(snap(1, { reviewDecision: "APPROVED", checks: [fail("nightly-audit"), fail("Deploy / staging")] }));
  gh.set(snap(2, { checks: [fail("nightly-audit"), fail("e2e")] }));
  const r = syncPrs(c);
  assert.deepEqual(r.queued, ["acme/app#2"], "only a real failure queues a round");
  assert.equal(status(1)?.waiting, "approved and green: ready for you to merge");
  assert.equal(prStage(status(1)?.snap as PrSnap), "ready");
  assert.deepEqual(
    status(2)?.items.map((i) => i.key),
    ["check:e2e:aaa111"],
    "the round's brief leaves the audit out",
  );
  // Taking a check off the list: the repo's PRs are read afresh, and it's a failure again.
  updateRepo(w.pc, "clone", { ignore_checks: ["Deploy / *"] });
  assert.equal(getPr(w.db, "acme/app#1")?.fingerprint, null);
  syncPrs(c);
  assert.deepEqual(
    status(1)?.items.map((i) => i.key),
    ["check:nightly-audit:aaa111"],
  );
});

test("the lead sets the checks the person leaves red when asked; a worker can't", () => {
  const set = 'radar repo set app --ignore_checks "nightly-audit"';
  const allowed = (role: string) =>
    decide({ tool: "bash", name: "Bash", input: { command: set }, cwd: "/tmp" }, loadRole(w.home, role), w.home).allow;
  assert.equal(allowed("lead"), true, '"ignore that failing workflow" is something to ask Radar');
  assert.equal(allowed("coder"), false, "a worker never decides what counts as done");
});

// ------------------------------------------------------------------------------------------------- two rounds
/** Two rounds on PR `n`, with every finding in `checks` still failing after each, then a third read. */
function twoRounds(gh: FakeGitHub, c: Parameters<typeof syncPrs>[0], n: number, checks: ReturnType<typeof fail>[], beforeThird = () => {}) {
  const read = (at: string) => gh.set(snap(n, { headSha: `h${n}`, updatedAt: at, checks }));
  read("t1");
  syncPrs(c);
  const t = getPr(w.db, `acme/app#${n}`)?.ticket as string;
  runRound(t);
  read("t2");
  syncPrs(c);
  runRound(t);
  beforeThird();
  read("t3");
  return { t, r: syncPrs(c) };
}

test("findings that survive two rounds reach the lead in one ask for the PR, and its answer acts on every one", () => {
  const { gh, c } = setup();
  const { t, r } = twoRounds(gh, c, 7, [fail("e2e"), fail("unit")]);
  assert.equal(r.escalated.length, 2);
  const open = listAsks(w.db, { status: "open" });
  assert.equal(open.length, 1, "one ask, not one per finding");
  const ask = open[0] as (typeof open)[number];
  assert.equal(ask.for_whom, "lead", "the lead decides first; askLeadMs later it's the person's");
  assert.match(ask.question, /2 findings after two rounds/);
  assert.deepEqual(ask.context.filter((x) => x.startsWith("pr-escalation:")).sort(), [
    "pr-escalation:acme/app#7|check:e2e:h7",
    "pr-escalation:acme/app#7|check:unit:h7",
  ]);
  const news = leadEvents(w.db, 0)
    .items.map((i) => i.text)
    .join("\n");
  assert.match(news, new RegExp(`acme/app#7 still has check:e2e:h7, check:unit:h7 after two rounds: ${ask.id} asks you`));
  // "Try once more": every finding in the ask gets one more round.
  answerAsk(w.db, "agent:lead", ask.id, { choice: 0 });
  syncPrs(c);
  assert.equal(getTicket(w.db, t)?.status, "todo");
  assert.deepEqual(
    status(7)
      ?.items.map((i) => i.key)
      .sort(),
    ["check:e2e:h7", "check:unit:h7"],
  );
});

test("no escalation while a step-back on the PR is open, and switching shepherding off withdraws one", () => {
  const { gh, c } = setup();
  // A step-back filed while its second round ran (another finding came back, say).
  const back = () =>
    createTicket(w.db, "conductor", {
      title: "Step back: acme/app#8 isn't converging",
      repo: "clone",
      stage: "stepback",
      labels: ["stepback", "pr:acme/app#8"],
      status: "todo",
    });
  assert.equal(twoRounds(gh, c, 8, [fail("e2e")], back).r.escalated.length, 0, "the step-back decides it");
  assert.equal(listAsks(w.db, { status: "open" }).length, 0);

  twoRounds(gh, c, 9, [fail("e2e")]);
  const ask = listAsks(w.db, { status: "open" })[0];
  assert.ok(ask);
  setShepherd(w.db, "human:t", false, { keys: ["acme/app#9"] });
  assert.equal(listAsks(w.db, { status: "open" }).length, 0, "nobody follows it now: nothing to decide");
});

test("a failing check out of rounds leaves the PR not green: it says what fails, and its stage agrees", () => {
  const { gh, c } = setup();
  twoRounds(gh, c, 10, [fail("Test / api 4/8")]);
  gh.set(snap(10, { headSha: "h10", updatedAt: "t4", reviewDecision: "APPROVED", checks: [fail("Test / api 4/8")] }));
  syncPrs(c);
  assert.equal(status(10)?.waiting, "failing Test / api 4/8, left to you");
  assert.equal(prStage(status(10)?.snap as PrSnap), "approved_blocked");
});

test("a conflict out of rounds says so, not that the host is still working it out", () => {
  const { gh, c } = setup();
  const conflict = { mergeable: "CONFLICTING", mergeState: "DIRTY", reviewDecision: "APPROVED" };
  gh.set(snap(11, conflict));
  syncPrs(c);
  const key = status(11)?.items[0]?.key as string;
  dispose(w.db, "acme/app#11", key, "skipped", "the person rebases it");
  gh.set(snap(11, { ...conflict, updatedAt: "t2" }));
  syncPrs(c);
  assert.equal(status(11)?.waiting, "conflicts with main: needs a rebase, left to you");
  assert.equal(prStage(status(11)?.snap as PrSnap), "approved_blocked");
});

// ------------------------------------------------------------------------------------------------- threads
test("a bot's reply after Radar answered a thread doesn't bring it back; a person's does", () => {
  const at = "2026-12-09T10:00:00Z";
  const comment = (id: string, author: string) => ({ id, author, body: `${author} says`, url: "", at });
  const thread = (comments: ReturnType<typeof comment>[]) =>
    snap(11, { threads: [{ id: "PRRT_1", isResolved: false, isOutdated: false, path: "a.ts", line: 3, comments }] });
  const items = (p: PrSnap) => workItems(p, "me").filter((i) => i.kind === "thread");
  const opened = [comment("c1", "coderabbitai[bot]"), comment("c2", "me")];
  assert.equal(items(thread([...opened, comment("c3", "coderabbitai[bot]")])).length, 0, "the bot's analysis chain isn't work");
  assert.equal(items(thread([...opened, comment("c3", "coderabbitai[bot]"), comment("c4", "sam")])).length, 1, "a person's follow-up is");
  assert.equal(items(thread([comment("c1", "coderabbitai[bot]")])).length, 1, "a bot's thread nobody answered still is");
});

// ------------------------------------------------------------------------------------------------- the lead's queue
test("a decision the lead leaves waiting is brought back to it: after 15 minutes, then at most hourly", () => {
  const t = createTicket(w.db, "agent:lead", { title: "Fix the audit", status: "todo" });
  const ask = createAsk(w.db, `agent:worker-${t.id}`, { ticket: t.id, question: "Keep the old column?" });
  assert.equal(ask.for_whom, "lead");
  assert.deepEqual(remindLead(w.db), [], "news of it went out when it was asked");
  advanceClock(PENDING_MS);
  assert.deepEqual(remindLead(w.db), [ask.id]);
  const line = leadEvents(w.db, 0).items.find((i) => i.kind === "lead_pending");
  assert.match(line?.text ?? "", /Still waiting on your decision[\s\S]*Keep the old column\? \(15 min\)/);
  advanceClock(10 * 60_000);
  assert.deepEqual(remindLead(w.db), [], "not again within the hour");
  advanceClock(REMIND_EVERY_MS);
  assert.deepEqual(remindLead(w.db, nowMs()), [ask.id]);
});
