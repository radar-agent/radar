import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { compile } from "../src/context/compile.ts";
import { recordRuling } from "../src/memory/journal.ts";
import { addBelief, createNote, invalidateBelief, staleBeliefs, trace } from "../src/memory/notes.ts";
import { addEvidence, createRule, patchRule, promoteReady, rulesInScope } from "../src/memory/rules.ts";
import { search } from "../src/memory/search.ts";
import { addSource } from "../src/memory/sources.ts";
import { addRepo } from "../src/pool/pool.ts";
import { createTicket } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

describe("beliefs", () => {
  test("superseding ends the old belief; beliefs resting on it become stale, transitively", () => {
    createNote(w.db, "human:t", { kind: "thread", title: "Pricing" });
    const a = addBelief(w.db, "t", { note: "pricing", claim: "Price is $10", basis: "observed", evidence: ["url:https://x"] });
    const b = addBelief(w.db, "t", {
      note: "pricing",
      claim: "Margin is fine",
      basis: "inferred",
      evidence: ["url:https://y"],
      rests_on: [`belief:${a.id}`],
    });
    addBelief(w.db, "t", {
      note: "pricing",
      claim: "We can discount",
      basis: "inferred",
      evidence: ["url:https://z"],
      rests_on: [`belief:${b.id}`],
    });
    assert.equal(staleBeliefs(w.db).length, 0);
    addBelief(w.db, "t", {
      note: "pricing",
      claim: "Price is $12",
      basis: "observed",
      evidence: ["url:https://x2"],
      supersedes: `belief:${a.id}`,
    });
    const stale = staleBeliefs(w.db)
      .map((s) => s.belief.id)
      .sort();
    assert.deepEqual(stale, ["pricing#b2", "pricing#b3"]);
    assert.match(trace(w.db, "pricing#b3").join("\n"), /no longer holds; superseded by pricing#b4/);
  });

  test("a belief needs evidence, and its basis is checked", () => {
    createNote(w.db, "t", { kind: "topic", title: "X" });
    assert.throws(() => addBelief(w.db, "t", { note: "x", claim: "c", basis: "observed", evidence: [] }), /evidence/);
    assert.throws(() => addBelief(w.db, "t", { note: "x", claim: "c", basis: "vibes" as never, evidence: ["url:a"] }), /basis/);
  });

  test("invalidated beliefs stay in history", () => {
    createNote(w.db, "t", { kind: "topic", title: "X" });
    const b = addBelief(w.db, "t", { note: "x", claim: "c", basis: "observed", evidence: ["url:a"] });
    invalidateBelief(w.db, "t", b.id);
    assert.equal((w.db.prepare("SELECT COUNT(*) AS n FROM beliefs").get() as { n: number }).n, 1);
  });
});

describe("rules: rulings vs suggestions", () => {
  test("only a person can accept; agents can only propose", () => {
    const r = createRule(w.db, "agent:worker-x", { statement: "Use early returns", domain: "code", source: "inferred" });
    assert.equal(r.status, "candidate");
    patchRule(w.db, "agent:worker-x", r.id, { status: "proposed" });
    assert.throws(() => patchRule(w.db, "agent:worker-x", r.id, { status: "accepted" }), /only the person/);
    // Radar records rulings you state, but promoting a rule to accepted is yours alone: a misled lead can't.
    assert.throws(() => patchRule(w.db, "human:me via lead", r.id, { status: "accepted" }), /only the person/);
    assert.throws(() => patchRule(w.db, "human:me via interviewer", r.id, { status: "accepted" }), /only the person/);
    assert.equal(patchRule(w.db, "human:me", r.id, { status: "accepted" }).status, "accepted");
  });

  test("a ruling you make starts accepted; a single remark can't be accepted", () => {
    const { rule } = recordRuling(w.db, "human:me", { type: "ruling", title: "Tabs", rule: { statement: "Use tabs", domain: "code" } });
    assert.equal(rule.status, "accepted");
    assert.throws(
      () => createRule(w.db, "human:me", { statement: "x", domain: "code", source: "single_remark", status: "accepted" }),
      /single remark/,
    );
  });

  test("candidates are promoted on independent evidence (one context counts once)", () => {
    const r = createRule(w.db, "agent:x", {
      statement: "Lead with the decision",
      domain: "comms",
      source: "repeated_edit",
      evidence: ["draft:dr-1#a"],
    });
    addEvidence(w.db, "agent:x", r.id, ["draft:dr-1#b"]);
    assert.equal(promoteReady(w.db).length, 0, "two edits of one draft are one signal");
    addEvidence(w.db, "agent:x", r.id, ["draft:dr-2", "draft:dr-3"]);
    assert.deepEqual(
      promoteReady(w.db).map((x) => x.id),
      [r.id],
    );
  });

  test("rules in scope: narrowest first, other scopes excluded", () => {
    const mk = (statement: string, scope: string) =>
      recordRuling(w.db, "human:me", { type: "ruling", title: statement, rule: { statement, domain: "code", scope } }).rule;
    mk("global rule", "global");
    mk("web rule", "repo:web");
    mk("api rule", "repo:api");
    assert.deepEqual(
      rulesInScope(w.db, ["code"], ["repo:web"]).map((r) => r.statement),
      ["web rule", "global rule"],
    );
  });
});

describe("search and the context compiler", () => {
  test("finds notes, beliefs and sources by words, with stemming", () => {
    createNote(w.db, "t", { kind: "thread", title: "Billing migration", body: "Moving invoices to Stripe" });
    addSource(w.db, w.home, "t", { kind: "meeting", title: "Finance sync", text: "We discussed invoicing timelines." });
    const refs = search(w.db, "invoice").map((h) => h.ref);
    assert.ok(refs.includes("note:billing-migration"));
    assert.ok(refs.includes(refs.find((r) => r.startsWith("source:")) as string));
    assert.deepEqual(search(w.db, "the and of"), [], "stop words only: no query");
  });

  test("a coder's context has its repo's rules and relevant memory, within budget", () => {
    addRepo(w.pc, { path: w.clone, pool_size: 1 });
    recordRuling(w.db, "human:me", {
      type: "ruling",
      title: "x",
      rule: { statement: "Never mock the database in tests", domain: "code", scope: "repo:clone", strength: "must" },
    });
    recordRuling(w.db, "human:me", {
      type: "ruling",
      title: "y",
      rule: { statement: "Write release notes in plain English", domain: "comms" },
    });
    createNote(w.db, "t", { kind: "thread", title: "Flaky checkout test", body: "The checkout test fails on CI when the cache is cold" });
    const t = createTicket(w.db, "t", { title: "Fix the flaky checkout test", repo: "clone", brief: "It fails on CI" });
    const c = compile(w, { role: "coder", ticket: t, dryRun: true });
    assert.match(c.system, /Never mock the database/);
    assert.doesNotMatch(c.system, /release notes/, "comms rules don't reach a coder");
    assert.match(c.prompt, /note:flaky-checkout-test/);
    assert.match(c.system, /How to disagree well/);
    assert.ok(c.tokens < c.role.budget, `${c.tokens} tokens`);
  });
});

test("once Radar has met the person, every agent's context says who it works for", () => {
  assert.doesNotMatch(compile(w, { role: "coder", task: "x", dryRun: true }).system, /Who you work for/);
  createNote(w.db, "human:me", { id: "me", kind: "person", title: "Sam: builds TypeScript services" });
  addBelief(w.db, "agent:interviewer", {
    note: "me",
    claim: "Wants terse updates: the answer first",
    basis: "reported",
    evidence: ["source:interview-1"],
  });
  for (const role of ["coder", "writer", "researcher"]) {
    const c = compile(w, { role, task: "x", dryRun: true });
    assert.match(c.system, /## Who you work for\nSam: builds TypeScript services\n- Wants terse updates/);
  }
});

test("Radar is itself only when it talks with you: persona, voice and state for the lead, none of it for workers", async () => {
  const { writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { createVoice } = await import("../src/voices/voices.ts");
  writeFileSync(join(w.home.root, "persona.md"), "## Who you are\nRadar, who hears the choppers first.");
  createVoice(w.db, "human:me", { name: "radar", card: { traits: ["answer first"], do: ["mark certainty"], dont: ["exclamation marks"] } });
  createNote(w.db, "human:me", {
    id: "me",
    kind: "person",
    title: "Sam: CTO",
    body: "# PROFILE.md — Sam\n\n## Role\nCTO.\n\n## A good week\nNo triage.",
  });
  const lead = compile({ ...w, cfg: w.cfg }, { role: "lead", task: "", dryRun: true });
  assert.match(lead.system, /hears the choppers first/);
  assert.match(lead.system, /## Your voice[\s\S]*answer first/);
  assert.match(lead.system, /## Who you work for\nSam: CTO[\s\S]*A good week/, "before any beliefs, the profile text stands in");
  assert.match(lead.system, /## Right now/);
  assert.match(lead.system, /## How Radar works/);
  assert.equal(lead.prompt, "", "the lead starts listening: no first message in the person's name");
  const coder = compile({ ...w, cfg: w.cfg }, { role: "coder", task: "x", dryRun: true });
  assert.doesNotMatch(coder.system, /choppers|## Your voice|## Right now|## How Radar works/);
});
