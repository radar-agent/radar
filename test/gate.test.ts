import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { consoleLogger } from "../src/lib/log.ts";
import { addRepo } from "../src/pool/pool.ts";
import { excluded, gate, openFindings, type Raw, type Reviewers, roundBrief, setOutcome } from "../src/review/gate.ts";
import { notesOf } from "../src/tasks/story.ts";
import { createTicket, getTicket } from "../src/tasks/tickets.ts";
import { g, type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => {
  w = world();
});
afterEach(() => w.cleanup());

const ctx = () => ({ db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off") });

function change(file: string, body: string) {
  writeFileSync(join(w.clone, file), body);
  g(w.clone, "add", ".");
  g(w.clone, "commit", "-qm", `change ${file}`);
}

function setup() {
  const repo = addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const t = createTicket(w.db, "t", { title: "Refuse redirects", repo: repo.name, brief: "Deliveries must not follow redirects." });
  g(w.clone, "checkout", "-q", "-b", "radar/x");
  w.db.prepare("UPDATE tickets SET branch = 'radar/x' WHERE id = ?").run(t.id);
  return { repo, ticket: () => getTicket(w.db, t.id) as NonNullable<ReturnType<typeof getTicket>> };
}

/** Reviewers that report what they're given, and a verifier that confirms or rejects by a rule. */
function fake(findings: Raw[], verdict: (f: Raw) => string = () => "confirmed") {
  const calls = { review: 0, verify: 0 };
  const r: Reviewers = {
    review: () => {
      calls.review++;
      return [
        { source: "claude", findings },
        { source: "codex", findings: findings.slice(0, 1) },
      ];
    },
    verify: ({ finding }) => {
      calls.verify++;
      return { verdict: verdict(finding), reason: "traced it" };
    },
  };
  return { r, calls };
}

const bug: Raw = {
  file: "deliver.ts",
  line: 3,
  kind: "correctness",
  severity: "important",
  summary: "follows redirects",
  failure_scenario: "a 302 sends the request inward",
};
const style: Raw = {
  file: "deliver.ts",
  line: 30,
  kind: "simplicity",
  severity: "important",
  summary: "duplicates sleep()",
  failure_scenario: "two copies drift",
};
const maybe: Raw = {
  file: "deliver.ts",
  line: 60,
  kind: "security",
  severity: "minor",
  summary: "logs the URL",
  failure_scenario: "userinfo in logs",
};

test("work on a trunk that was never pushed is reviewed against the trunk, not against what the remote has", () => {
  const repo = addRepo(w.pc, { path: w.clone, pool_size: 1 });
  // The trunk: work that landed locally and was never pushed.
  g(w.clone, "checkout", "-q", "-b", "radar/catalog--trunk");
  change("purchase-order.ts", "export const lock = () => true;\n");
  g(w.clone, "checkout", "-q", "-b", "radar/x");
  change("deliver.ts", "export const deliver = () => fetch(url);\n");
  const t = createTicket(w.db, "t", {
    title: "Refuse redirects",
    repo: repo.name,
    base: "radar/catalog--trunk",
    brief: "Deliveries must not follow redirects.",
  });
  w.db.prepare("UPDATE tickets SET branch = 'radar/x' WHERE id = ?").run(t.id);
  const seen: string[] = [];
  const r: Reviewers = {
    review: ({ diff }) => {
      seen.push(diff);
      return [{ source: "claude", findings: [] }];
    },
    verify: () => ({ verdict: "confirmed", reason: "" }),
  };
  gate(ctx(), getTicket(w.db, t.id) as NonNullable<ReturnType<typeof getTicket>>, repo, w.clone, r);
  assert.equal(seen.length, 1);
  assert.match(seen[0] as string, /deliver\.ts/);
  assert.doesNotMatch(seen[0] as string, /purchase-order\.ts/, "the trunk's own work isn't the ticket's change");
});

test("verified correctness and security block; the rest is advisory; a head is reviewed once; both reviewers' twin is one finding", () => {
  const { repo, ticket } = setup();
  change("deliver.ts", "export const deliver = () => fetch(url);\n");
  const { r, calls } = fake([bug, style, maybe], (f) => (f.summary === maybe.summary ? "plausible" : "confirmed"));
  const res = gate(ctx(), ticket(), repo, w.clone, r);
  assert.equal(res.status, "blocked");
  if (res.status !== "blocked") return;
  assert.deepEqual(
    res.blocking.map((f) => [f.summary, f.source]),
    [["follows redirects", "claude+codex"]],
  );
  assert.deepEqual(res.advisory.map((f) => f.summary).sort(), ["duplicates sleep()", "logs the URL"]);
  assert.equal(calls.verify, 3, "every merged finding verified once");
  assert.match(roundBrief(res, ticket().id), /Sort every finding before fixing any[\s\S]*radar finding <id> fixed\|refuted/);
  assert.equal(gate(ctx(), ticket(), repo, w.clone, r).status, "skipped", "the same head isn't reviewed twice");
  assert.equal(calls.review, 1);
  assert.equal(openFindings(w.db, ticket().id).length, 1, "the worker must say what it did about it");
  setOutcome(w.db, "agent:worker-x", res.blocking[0]?.id as string, "fixed", "redirect: manual, with a test");
  assert.equal(openFindings(w.db, ticket().id).length, 0);
});

test("a secret in the change stops the review before anything is sent", () => {
  const { repo, ticket } = setup();
  change("config.ts", 'export const token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789ABCD";\n');
  const { r, calls } = fake([bug]);
  const res = gate(ctx(), ticket(), repo, w.clone, r);
  assert.equal(res.status, "secret");
  assert.equal(calls.review, 0, "no model saw it");
});

test("lockfiles, vendored and generated files never go out; a change of only those isn't reviewed", () => {
  assert.equal(excluded("pnpm-lock.yaml"), "lockfile");
  assert.equal(excluded("web/node_modules/x/index.js"), "vendored");
  assert.equal(excluded("dist/app.js"), "generated");
  assert.equal(excluded("src/build/plan.ts"), null, "src/build is source");
  assert.equal(excluded("deploy/.env.production"), "credentials");
  const { repo, ticket } = setup();
  change("pnpm-lock.yaml", "lockfileVersion: 9\n");
  assert.equal(gate(ctx(), ticket(), repo, w.clone, fake([bug]).r).status, "skipped");
});

test("never a third round, and a finding back where a round fixed it: both step back instead", () => {
  const { repo, ticket } = setup();
  change("deliver.ts", "v1\n");
  const first = gate(ctx(), ticket(), repo, w.clone, fake([bug]).r);
  assert.equal(first.status === "blocked" && first.round, 1);
  setOutcome(w.db, "agent:worker-x", (first as { blocking: { id: string }[] }).blocking[0]?.id as string, "fixed", "done");
  change("deliver.ts", "v2\n");
  // The same place, the same kind, after a round that "fixed" it: not another round.
  const again = gate(ctx(), ticket(), repo, w.clone, fake([{ ...bug, line: 5, summary: "still follows a 307" }]).r);
  assert.equal(again.status, "stepback");
  const back = w.db.prepare("SELECT role, brief FROM tickets WHERE stage = 'stepback'").get() as { role: string; brief: string };
  assert.match(back.brief, /came back where a round fixed it[\s\S]*The ledger/);

  const other = createTicket(w.db, "t", { title: "Another", repo: repo.name });
  w.db.prepare("UPDATE tickets SET branch = 'radar/x' WHERE id = ?").run(other.id);
  const t2 = () => getTicket(w.db, other.id) as NonNullable<ReturnType<typeof getTicket>>;
  for (const [i, line] of [
    [1, 100],
    [2, 200],
  ] as const) {
    change("deliver.ts", `round ${i}\n`);
    assert.equal(gate(ctx(), t2(), repo, w.clone, fake([{ ...bug, line, summary: `new bug ${i}` }]).r).status, "blocked");
  }
  change("deliver.ts", "round 3\n");
  assert.equal(
    gate(ctx(), t2(), repo, w.clone, fake([{ ...bug, line: 300, summary: "new bug 3" }]).r).status,
    "stepback",
    "a third blocked review steps back",
  );
});

test("the ticket's story notes each review: what a round found, and how each finding was settled when it passes", () => {
  const { repo, ticket } = setup();
  change("deliver.ts", "v1\n");
  const first = gate(ctx(), ticket(), repo, w.clone, fake([bug, style], (f) => (f.summary === bug.summary ? "confirmed" : "rejected")).r);
  assert.equal(first.status, "blocked");
  setOutcome(
    w.db,
    "agent:worker-x",
    (first as { blocking: { id: string }[] }).blocking[0]?.id as string,
    "fixed",
    "redirect: manual, with a test",
  );
  change("deliver.ts", "v2\n");
  assert.equal(gate(ctx(), ticket(), repo, w.clone, fake([]).r).status, "pass");
  assert.deepEqual(
    notesOf(w.db, ticket().id).map((n) => [n.by, n.kind, n.text]),
    [
      ["radar", "review", "Review round 1: 1 blocking finding.\n- deliver.ts:3 (important): follows redirects"],
      [
        "radar",
        "review",
        "Review passed.\nHow the blocking findings were settled:\n- deliver.ts:3 (important): follows redirects (fixed: redirect: manual, with a test)",
      ],
    ],
  );
});

test("a clean change passes", () => {
  const { repo, ticket } = setup();
  change("deliver.ts", "fine\n");
  assert.equal(gate(ctx(), ticket(), repo, w.clone, fake([style], () => "rejected").r).status, "pass");
  const ev = w.db.prepare("SELECT payload FROM events WHERE kind = 'gate' ORDER BY seq DESC LIMIT 1").get() as { payload: string };
  assert.deepEqual(JSON.parse(ev.payload).reviewers, ["claude", "codex"], "the gate says who reviewed");
  assert.equal(JSON.parse(ev.payload).alone, undefined);
});

test("a review by one reviewer alone says so, for the lead to see", () => {
  const { repo, ticket } = setup();
  change("deliver.ts", "fine\n");
  const one: Reviewers = {
    review: () => [{ source: "claude/subscription/sonnet", findings: [] }],
    verify: () => ({ verdict: "confirmed", reason: "" }),
  };
  assert.equal(gate(ctx(), ticket(), repo, w.clone, one).status, "pass");
  const ev = w.db.prepare("SELECT payload FROM events WHERE kind = 'gate' ORDER BY seq DESC LIMIT 1").get() as { payload: string };
  assert.deepEqual(JSON.parse(ev.payload), {
    status: "pass",
    head: JSON.parse(ev.payload).head,
    blocking: 0,
    advisory: 0,
    reviewers: ["claude/subscription/sonnet"],
    alone: true,
  });
  const run = w.db.prepare("SELECT note FROM review_runs WHERE ticket = ?").get(ticket().id) as { note: string };
  assert.match(run.note, /claude\/subscription\/sonnet reviewed alone/);
});

test("a class of mistake caught on two changes becomes a candidate rule; the loop's numbers add up", async () => {
  const { learnFromFindings, loopMetrics } = await import("../src/review/learn.ts");
  const { repo, ticket } = setup();
  change("a.ts", "a\n");
  gate(ctx(), ticket(), repo, w.clone, fake([{ ...bug, class: "Missing null check" }]).r);
  const other = createTicket(w.db, "t", { title: "Other", repo: repo.name });
  w.db.prepare("UPDATE tickets SET branch = 'radar/x' WHERE id = ?").run(other.id);
  change("b.ts", "b\n");
  gate(ctx(), getTicket(w.db, other.id) as never, repo, w.clone, fake([{ ...bug, file: "b.ts", class: "missing null-check" }]).r);
  const rule = w.db.prepare("SELECT statement, status, strength FROM rules WHERE statement LIKE 'Watch for%'").get() as {
    statement: string;
    status: string;
    strength: string;
  };
  assert.match(rule.statement, /Watch for Missing null check: the review caught it on 2 changes/);
  assert.equal(rule.status, "proposed", "the person accepts it");
  assert.deepEqual(learnFromFindings(w.db), [], "once per class");
  const coder = loopMetrics(w.db).find((m) => m.role === "coder");
  assert.equal(coder?.reviews, 2);
  assert.equal(coder?.blockedRounds, 2);
  assert.equal(coder?.findings, 2);
});

test("the secret scan judges what the change adds; a matching line it didn't write is withheld, not blamed", async () => {
  const { scanDiff } = await import("../src/review/secrets.ts");
  const token = "Zx8Qp2Lm9Rt4Vb7Nc1Kd6Hs3Jf5Gw0Ya";
  const diff = [
    "diff --git a/.env.example b/.env.example",
    "--- a/.env.example",
    "+++ b/.env.example",
    "@@ -1,3 +1,3 @@",
    ` LEGACY_TOKEN=${token}`,
    `-OLD_API_KEY=${token}`,
    "+NEW_FLAG=true",
    "",
  ].join("\n");
  const r = scanDiff(diff);
  assert.deepEqual(r.added, [], "nothing new: the run goes on");
  assert.equal(r.withheld, 2);
  assert.doesNotMatch(r.outbound, new RegExp(token), "but those lines don't leave");
  assert.match(r.outbound, /\+NEW_FLAG=true/);
  assert.deepEqual(
    scanDiff(`+++ b/x\n+API_TOKEN=${token}\n`).added,
    ["generic-secret-assignment-unquoted (x)"],
    "an added unquoted secret is caught, and the file named",
  );
  // A merge of the default branch brings its lines in as added: one already there, unchanged, isn't the change's own.
  const merged = scanDiff(
    `+++ b/test/fixtures.ts\n+API_TOKEN=${token}\n`,
    undefined,
    (path, line) => path === "test/fixtures.ts" && line === `API_TOKEN=${token}`,
  );
  assert.deepEqual(merged.added, [], "a line the default branch already has doesn't stop the run");
  assert.equal(merged.withheld, 1, "and isn't sent either");
});

// A finding a worker files elsewhere, raised again by reviewers in later rounds.
const skill: Raw = {
  file: ".claude/skills/release-notes/SKILL.md",
  line: 42,
  kind: "correctness",
  severity: "important",
  summary: "SKILL.md still lists the step this ticket removes",
  failure_scenario: "an agent following the skill runs a step that no longer exists",
};

test("reviewers get the whole brief, its scope included, and every earlier decision", () => {
  const { repo, ticket } = setup();
  const scope = "Review scope: the rebase and its clashes only; .claude/skills is out of scope.";
  w.db
    .prepare("UPDATE tickets SET brief = ? WHERE id = ?")
    .run(`${"Rebase the trunk onto master and settle each clash. ".repeat(27)}\n\n${scope}`, ticket().id);
  assert.ok(ticket().brief.indexOf(scope) > 1400);
  const seen: { intent: string; decided: string[] }[] = [];
  const r: Reviewers = {
    review: ({ intent, decided }) => {
      seen.push({ intent, decided: decided.map((d) => `${d.id} ${d.outcome}: ${d.why}`) });
      return [{ source: "claude", findings: [skill] }];
    },
    verify: () => ({ verdict: "confirmed", reason: "line 42 still says so" }),
  };
  change("deliver.ts", "v1\n");
  const first = gate(ctx(), ticket(), repo, w.clone, r);
  assert.ok(seen[0]?.intent.includes(scope), "the scope reached the reviewer");
  assert.deepEqual(seen[0]?.decided, []);
  const id = (first as { blocking: { id: string }[] }).blocking[0]?.id as string;
  setOutcome(w.db, "agent:worker-x", id, "filed", "rd-d0h6yv: out of this ticket's scope");
  change("deliver.ts", "v2\n");
  gate(ctx(), ticket(), repo, w.clone, r);
  assert.deepEqual(seen[1]?.decided, [`${id} filed: rd-d0h6yv: out of this ticket's scope`]);
});

test("a finding back where one was filed stops blocking only when the verifier says it's the same claim", () => {
  const { repo, ticket } = setup();
  const earlier: (string | undefined)[] = [];
  const verifier = (same: boolean): Reviewers => ({
    review: () => [{ source: "claude", findings: [skill] }],
    verify: ({ earlier: e }) => {
      earlier.push(e?.id);
      return { verdict: "confirmed", reason: "line 42 still says so", ...(e ? { same } : {}) };
    },
  });
  change("deliver.ts", "v1\n");
  const first = gate(ctx(), ticket(), repo, w.clone, verifier(true));
  assert.equal(first.status, "blocked");
  const id = (first as { blocking: { id: string }[] }).blocking[0]?.id as string;
  setOutcome(w.db, "agent:worker-x", id, "filed", "rd-d0h6yv");

  // The verifier says it's a different claim at the same spot: it still blocks.
  change("deliver.ts", "v2\n");
  const different = gate(ctx(), ticket(), repo, w.clone, verifier(false));
  assert.equal(different.status, "blocked");
  assert.deepEqual(earlier, [undefined, id], "the verifier saw the earlier decision");
  const again = (different as { blocking: { id: string }[] }).blocking[0]?.id as string;
  setOutcome(w.db, "agent:worker-x", again, "filed", "rd-d0h6yv, again");

  // The same claim, already filed: advisory, with the decision as its reason; the change passes.
  change("deliver.ts", "v3\n");
  const same = gate(ctx(), ticket(), repo, w.clone, verifier(true));
  assert.equal(same.status, "pass");
  if (same.status !== "pass") return;
  assert.equal(same.advisory.length, 1);
  assert.match(same.advisory[0]?.reason ?? "", new RegExp(`the same claim as ${again}, filed`));
});

test("a refuted finding that comes back still blocks when the verifier confirms it: the step-back decides", () => {
  const { repo, ticket } = setup();
  const r: Reviewers = {
    review: () => [{ source: "claude", findings: [bug] }],
    verify: ({ earlier }) => ({ verdict: "confirmed", reason: "traced it", ...(earlier ? { same: true } : {}) }),
  };
  change("deliver.ts", "v1\n");
  const first = gate(ctx(), ticket(), repo, w.clone, r);
  setOutcome(
    w.db,
    "agent:worker-x",
    (first as { blocking: { id: string }[] }).blocking[0]?.id as string,
    "refuted",
    "redirects are off in the client",
  );
  change("deliver.ts", "v2\n");
  assert.equal(gate(ctx(), ticket(), repo, w.clone, r).status, "blocked");
});

test("no reviewer could run: nothing passes, and the same head is reviewed when it comes back", () => {
  const { repo, ticket } = setup();
  change("deliver.ts", "export const deliver = () => fetch(url);\n");
  let up = false;
  const r: Reviewers = {
    review: () => (up ? [{ source: "claude", findings: [] }] : []),
    verify: () => ({ verdict: "confirmed", reason: "" }),
  };
  const first = gate(ctx(), ticket(), repo, w.clone, r);
  assert.equal(first.status, "unreviewed", "zero reviewers is not a pass");
  const ev = w.db.prepare("SELECT payload FROM events WHERE kind = 'gate' AND ticket = ?").get(ticket().id) as { payload: string };
  assert.equal(JSON.parse(ev.payload).status, "unreviewed");
  up = true;
  assert.equal(gate(ctx(), ticket(), repo, w.clone, r).status, "pass", "the head wasn't marked reviewed, so it's reviewed now");
});

test("gateScope since-last-pass: a review after the first reads only the new commits, with the last review's findings; a rebase reads it all again", () => {
  const { repo, ticket } = setup();
  const c = { ...ctx(), cfg: { ...w.cfg, gateScope: "since-last-pass" as const } };
  const seen: { diff: string; since?: string; found: number }[] = [];
  const r: Reviewers = {
    review: ({ diff, since }) => {
      seen.push({ diff, ...(since ? { since: since.head, found: since.findings.length } : { found: 0 }) });
      return seen.length === 1 ? [{ source: "claude", findings: [bug] }] : [{ source: "claude", findings: [] }];
    },
    verify: () => ({ verdict: "confirmed", reason: "traced it" }),
  };
  change("deliver.ts", "export const deliver = () => fetch(url);\n");
  const first = gate(c, ticket(), repo, w.clone, r);
  assert.equal(first.status, "blocked", "the first review reads the whole change");
  assert.equal(seen[0]?.since, undefined);
  assert.match(seen[0]?.diff ?? "", /fetch\(url\)/);

  change("redirect.ts", "export const manual = { redirect: 'manual' };\n");
  assert.equal(gate(c, ticket(), repo, w.clone, r).status, "pass");
  assert.equal(seen[1]?.since, first.head, "the second reads from the head the first reviewed");
  assert.equal(seen[1]?.found, 1, "with the first review's finding");
  assert.match(seen[1]?.diff ?? "", /redirect: 'manual'/);
  assert.doesNotMatch(seen[1]?.diff ?? "", /fetch\(url\)/, "and none of what it already read");
  const gateEvents = w.db
    .prepare("SELECT json_extract(payload, '$.since') AS since FROM events WHERE kind = 'gate' ORDER BY seq")
    .all() as {
    since: string | null;
  }[];
  assert.deepEqual(
    gateEvents.map((e) => e.since),
    [null, first.head],
    "the gate's event says where a review read from",
  );

  // Rewritten history: the reviewed head is no longer in the branch, so the whole change is read again.
  g(w.clone, "reset", "-q", "--soft", "HEAD~2");
  g(w.clone, "commit", "-qm", "squashed");
  gate(c, ticket(), repo, w.clone, r);
  assert.equal(seen[2]?.since, undefined);
  assert.match(seen[2]?.diff ?? "", /fetch\(url\)/);

  // The default reads the whole change every time.
  change("more.ts", "export const more = 1;\n");
  gate(ctx(), ticket(), repo, w.clone, r);
  assert.equal(seen[3]?.since, undefined);
  assert.match(seen[3]?.diff ?? "", /fetch\(url\)/);
});
