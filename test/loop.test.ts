import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { handBackProblem } from "../src/conductor/handback.ts";
import { howTo } from "../src/conductor/worker.ts";
import { inboxItems } from "../src/inbox/inbox.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { listEntries } from "../src/memory/journal.ts";
import { decide } from "../src/policy/policy.ts";
import { addRepo, lease } from "../src/pool/pool.ts";
import { loadRole } from "../src/roles/roles.ts";
import { draftPath } from "../src/tasks/pr-draft.ts";
import { acceptProposal, proposalStats, rejectProposal } from "../src/tasks/proposals.ts";
import { claim, createTicket, getTicket } from "../src/tasks/tickets.ts";
import { g, type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => {
  w = world();
});
afterEach(() => w.cleanup());

const ctx = () => ({ db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off"), actor: "human:me" });

test("a worker's code isn't handed back until it's committed, free of WIP commits, and has its PR written", () => {
  const repo = addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const t = createTicket(w.db, "t", { title: "Refuse redirects", repo: repo.name });
  claim(w.db, "conductor", t.id, "w1", 60_000);
  const slot = lease(w.pc, t.id);
  const ticket = () => getTicket(w.db, t.id) as NonNullable<ReturnType<typeof getTicket>>;
  assert.equal(handBackProblem(ctx() as never, ticket()), null, "nothing changed yet: nothing to judge");
  writeFileSync(join(slot.path, "fix.txt"), "fix\n");
  assert.match(handBackProblem(ctx() as never, ticket()) ?? "", /uncommitted changes/);
  g(slot.path, "add", ".");
  g(slot.path, "-c", "user.name=radar", "-c", "user.email=radar@localhost", "commit", "-qm", "wip(x): saved", "-m", "Radar-WIP: true");
  assert.match(handBackProblem(ctx() as never, ticket()) ?? "", /WIP commits/);
  g(slot.path, "reset", "--soft", "HEAD~1");
  g(slot.path, "commit", "-qm", "fix(api): refuse redirects (ABC-1)");
  assert.match(handBackProblem(ctx() as never, ticket()) ?? "", /no pull request draft/);
  writeFileSync(draftPath(w.home, t.id), "# fix(api): refuse redirects (ABC-1)\n\n## Why\n\nBecause.\n");
  assert.equal(handBackProblem(ctx() as never, ticket()), null);
});

test("work that lands locally is handed back without a PR draft: it opens no PR", () => {
  const repo = addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const t = createTicket(w.db, "t", { title: "Refuse redirects", repo: repo.name, land: "local" });
  claim(w.db, "conductor", t.id, "w1", 60_000);
  const slot = lease(w.pc, t.id);
  writeFileSync(join(slot.path, "fix.txt"), "fix\n");
  g(slot.path, "add", ".");
  g(slot.path, "-c", "user.name=radar", "-c", "user.email=radar@localhost", "commit", "-qm", "fix(api): refuse redirects");
  assert.equal(handBackProblem(ctx() as never, getTicket(w.db, t.id) as never), null);
});

test("the worker's instructions: check the brief first (stale ones especially), never edit a test to pass, write the PR before the code", () => {
  const t = createTicket(w.db, "t", { title: "Old work" });
  const fresh = howTo(getTicket(w.db, t.id) as never, "/slot", true, false, "/ctx/rd-x.pr.md");
  assert.match(fresh, /test the brief against the code/);
  assert.doesNotMatch(fresh, /more than a week old/);
  assert.match(fresh, /Never edit a test or an acceptance criterion/);
  assert.match(fresh, /pull request you'd open at \/ctx\/rd-x\.pr\.md/);
  w.db.prepare("UPDATE tickets SET created_at = created_at - 8 * 86400000 WHERE id = ?").run(t.id);
  assert.match(howTo(getTicket(w.db, t.id) as never, "/slot", true, false, "/d"), /more than a week old/);
});

test("proposals are the lead's to decide, against the code, and every decision is journalled", () => {
  const a = createTicket(w.db, "t", { title: "Add SSO criteria" });
  const b = createTicket(w.db, "t", { title: "Split the delete" });
  for (const [t, outcome] of [
    [a, "already-done"],
    [b, "propose"],
  ] as const) {
    w.db
      .prepare("UPDATE tickets SET status = 'review', outcome = ?, handoff = 'mock-idp has been in the stack since 10-15' WHERE id = ?")
      .run(outcome, t.id);
  }
  // Not in the person's inbox while the lead decides.
  assert.equal(inboxItems(ctx() as never).filter((i) => i.kind === "review").length, 0);
  assert.equal(
    decide(
      { tool: "bash", name: "Bash", input: { command: `radar proposal accept ${a.id} --why x` }, cwd: "/tmp" },
      loadRole(w.home, "coder"),
      w.home,
    ).allow,
    false,
  );
  assert.throws(() => acceptProposal(w.db, "agent:lead", a.id, ""), /say why/);
  assert.equal(acceptProposal(w.db, "agent:lead", a.id, "Confirmed: 56786a8dee added it").status, "done");
  const re = rejectProposal(w.db, "agent:lead", b.id, "The split is what ENG-1 asks for");
  assert.equal(re.status, "todo");
  assert.equal(re.outcome, null);
  assert.match(re.handoff, /The lead rejected this propose: The split is what ENG-1 asks for/);
  assert.deepEqual(
    listEntries(w.db, { type: "decision" })
      .map((e) => e.title.split(":")[0])
      .sort(),
    [`Accepted ${a.id}'s already-done`, `Rejected ${b.id}'s propose`],
  );
  assert.deepEqual(proposalStats(w.db, 0), { accepted: 1, rejected: 1 });
  assert.throws(() => acceptProposal(w.db, "agent:lead", b.id, "x"), /no proposal waiting/);
});

test("a code review entry is the pull request it would be, with the worker's notes beside it", () => {
  const repo = addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const t = createTicket(w.db, "t", { title: "Refuse redirects", repo: repo.name });
  g(w.clone, "checkout", "-q", "-b", "radar/x");
  writeFileSync(join(w.clone, "fix.txt"), "fix\n");
  g(w.clone, "add", ".");
  g(w.clone, "commit", "-qm", "fix(api): refuse redirects");
  g(w.clone, "checkout", "-q", "main");
  w.db.prepare("UPDATE tickets SET status = 'review', branch = 'radar/x', handoff = 'I could not read Linear.' WHERE id = ?").run(t.id);
  const item = () => inboxItems(ctx() as never).find((i) => i.id === t.id);
  assert.ok(item()?.facts?.some((f) => /no PR draft yet/.test(f)));
  assert.deepEqual(
    item()?.actions.map((x) => x.key),
    ["w", "a", "x"],
    "nothing to publish without a draft: prepare it first",
  );
  writeFileSync(draftPath(w.home, t.id), "# fix(api): refuse redirects (ABC-1)\n\n## Why\n\nTargets could redirect us inward.\n");
  const it = item();
  assert.equal(it?.title, `[${repo.name}] fix(api): refuse redirects (ABC-1)`);
  assert.match(it?.detail ?? "", /^## Why/);
  assert.equal(it?.markdown, true);
  assert.equal(it?.notes, "I could not read Linear.");
  assert.deepEqual(
    it?.actions.map((x) => x.label),
    ["open for review", "open as draft", "done without a PR", "cancel"],
  );
});

test("risk and effort: full risk means high effort at least; never max; xhigh needs a reason; a full repo makes every ticket full", async () => {
  const { riskOf, riskyPaths, setRisk } = await import("../src/tasks/risk.ts");
  const repo = addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const t = createTicket(w.db, "t", { title: "x", repo: repo.name });
  assert.deepEqual(riskOf(w.db, getTicket(w.db, t.id) as never), { risk: "standard", effort: "medium" });
  assert.throws(() => setRisk(w.db, "agent:lead", t.id, { effort: "max" }), /never max/);
  assert.throws(() => setRisk(w.db, "agent:lead", t.id, { effort: "low" }), /nothing below medium/);
  assert.throws(() => setRisk(w.db, "agent:lead", t.id, { effort: "xhigh" }), /say why/);
  assert.deepEqual(setRisk(w.db, "agent:lead", t.id, { risk: "full" }), { risk: "full", effort: "high" }, "the floor rises with the risk");
  assert.throws(() => setRisk(w.db, "agent:lead", t.id, { effort: "medium" }), /can't go below high/);
  assert.deepEqual(setRisk(w.db, "agent:lead", t.id, { effort: "xhigh", why: "auth rewrite before the audit" }), {
    risk: "full",
    effort: "xhigh",
  });
  w.db.prepare("UPDATE repos SET risk = 'full' WHERE name = ?").run(repo.name);
  const u = createTicket(w.db, "t", { title: "y", repo: repo.name });
  assert.deepEqual(riskOf(w.db, getTicket(w.db, u.id) as never), { risk: "full", effort: "high" });
  assert.throws(() => setRisk(w.db, "agent:lead", u.id, { risk: "standard" }), /full-risk repo/);
  assert.deepEqual(riskyPaths(["src/api/users.ts", "db/migrations/0042_add.sql", "src/auth/session.ts", "docs/readme.md"]), [
    "db/migrations/0042_add.sql",
    "src/auth/session.ts",
  ]);
});

test("Claude Code workers run at the ticket's effort", async () => {
  const { ClaudeHarness } = await import("../src/harness/claude/index.ts");
  const s = new ClaudeHarness(w.cfg).streamCommand({
    role: "coder",
    system: "",
    prompt: "",
    cwd: "/c",
    tools: [],
    tier: "frontier",
    scratchDir: w.dir,
    effort: "high",
  });
  assert.deepEqual(s.argv.slice(s.argv.indexOf("--effort"), s.argv.indexOf("--effort") + 2), ["--effort", "high"]);
});

test("breaking a rule on purpose is recorded with its reason; a rule broken often is flagged for rewording", async () => {
  const { departRule, oftenDeparted } = await import("../src/memory/departures.ts");
  const { createRule } = await import("../src/memory/rules.ts");
  const r = createRule(w.db, "human:me", {
    statement: "Don't weaken a test to make a change pass",
    domain: "code",
    scope: "global",
    strength: "must",
    kind: "ruling",
    status: "accepted",
    source: "explicit_ruling",
  } as never);
  assert.throws(() => departRule(w.db, "agent:worker-rd-1", r.id, "", "rd-1"), /say why/);
  for (let i = 0; i < 3; i++) departRule(w.db, "agent:worker-rd-1", r.id, "the snapshot is the intended new output", "rd-1");
  assert.equal(oftenDeparted(w.db, 0)[0]?.n, 3);
  assert.equal(
    decide(
      { tool: "bash", name: "Bash", input: { command: `radar rule depart ${r.id} --why x` }, cwd: "/tmp" },
      loadRole(w.home, "researcher"),
      w.home,
    ).allow,
    true,
    "even read-only roles can say so",
  );
});

test("the lead's conversation resumes with today's instructions; a new one gets an id Radar chose", async () => {
  const { ClaudeHarness, claudeTranscript } = await import("../src/harness/claude/index.ts");
  const h = new ClaudeHarness(w.cfg);
  const base = {
    role: "lead",
    system: "today's prompt",
    prompt: "first message",
    cwd: "/h",
    tools: [],
    tier: "frontier" as const,
    scratchDir: w.dir,
  };
  const { ownCommand } = await import("../src/harness/kit.ts");
  const resumed = ownCommand(h.interactiveCommand({ ...base, session: { id: "abc", resume: true } }));
  assert.deepEqual(resumed.slice(0, 3), ["claude", "--resume", "abc"]);
  assert.ok(resumed.includes("--append-system-prompt-file"), "today's system prompt");
  assert.equal(resumed.at(-1), "first message", "a prompt goes in as the resumed conversation's next message");
  const fresh = ownCommand(h.interactiveCommand({ ...base, session: { id: "new-id", resume: false } }));
  assert.deepEqual(fresh.slice(0, 3), ["claude", "--session-id", "new-id"]);
  assert.equal(fresh.at(-1), "first message");
  assert.equal(claudeTranscript("/Users/x/.radar", "abc", { CLAUDE_CONFIG_DIR: "/c" }), "/c/projects/-Users-x--radar/abc.jsonl");
});

test("a review the lead owns stays off the person's inbox and on the lead's list, until it's handed over", async () => {
  const { situation } = await import("../src/context/situation.ts");
  const t = createTicket(w.db, "t", { title: "Land trunk work" });
  w.db.prepare("UPDATE tickets SET status = 'review', assignee = 'lead', handoff = 'merged locally' WHERE id = ?").run(t.id);
  const parked = createTicket(w.db, "t", { title: "Outage casualty" });
  w.db.prepare("UPDATE tickets SET status = 'backlog', assignee = 'lead', last_error = 'exited in 1.5s' WHERE id = ?").run(parked.id);
  assert.equal(inboxItems(ctx() as never).length, 0, "nothing for the person");
  const s = situation({ db: w.db, home: w.home, cfg: w.cfg });
  assert.match(s, /0 review\(s\), 0 parked after failing/);
  assert.match(s, new RegExp(`Yours to move[^\\n]*${t.id} \\(review\\)[^\\n]*${parked.id} \\(backlog\\)`));
  w.db.prepare("UPDATE tickets SET assignee = NULL WHERE id = ?").run(t.id);
  assert.deepEqual(
    inboxItems(ctx() as never).map((i) => i.id),
    [t.id],
    "handed over: the person sees it",
  );
});
