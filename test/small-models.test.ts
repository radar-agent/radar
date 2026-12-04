// Code on small models (src/conductor/small.ts, docs/plans/small-models.md). A local model's three code tickets cost
// more frontier tokens in review and rescue than they saved: it ignored the scope it was given and invented a schema
// key (three rounds and a step-back), ran 70 minutes and overbuilt a two-line fix, and committed on another PR's
// branch. So a frontier model plans first, code checks run before any review, and the work moves to a frontier
// model early.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { routeForTicket } from "../src/conductor/conductor.ts";
import { checkChange, ESCALATED, escalate, isSmall, needsPlan, planRefused, specOf } from "../src/conductor/small.ts";
import { parseRoute } from "../src/harness/routes.ts";
import { run } from "../src/lib/run.ts";
import { blockersOf, createTicket, patchTicket } from "../src/tasks/tickets.ts";
import { Sim } from "./sim.ts";

const BOX = "pi/box/local";
const catalog = { models: { [BOX]: { tags: ["small"], enabled: true } } };
let sim: Sim | null = null;
const dirs: string[] = [];
afterEach(() => {
  sim?.close();
  sim = null;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A finished plan for `id`, as the planner hands it back. */
function planned(s: Sim, id: string, handoff: string, outcome?: string) {
  const p = createTicket(s.db, "radar", { title: `Plan: ${id}`, repo: "clone", role: "planner", labels: ["plan", `ticket:${id}`] });
  s.db.prepare("UPDATE tickets SET status = 'done', handoff = ?, outcome = ? WHERE id = ?").run(handoff, outcome ?? null, p.id);
  return p.id;
}

test("small means tagged small, or a model on your own server unless tagged frontier", () => {
  assert.equal(isSmall({ catalog }, BOX), true);
  assert.equal(isSmall({ catalog: {} }, "claude/subscription/opus"), false);
  assert.equal(
    isSmall({ catalog: { models: { "claude/subscription/haiku": { tags: ["frontier"] } } } }, parseRoute("claude/subscription/haiku@low")),
    false,
  );
  assert.equal(
    isSmall({ catalog: { models: { "claude/subscription/haiku": { tags: ["small"] } } } }, parseRoute("claude/subscription/haiku@low")),
    true,
    "the effort doesn't change what the model is",
  );
});

test("code bound for a small model is planned first by a frontier model, and runs once the plan is done", async () => {
  sim = new Sim({ start: "2026-12-03T09:00:00Z", routes: { "*": ["claude/subscription/opus"] }, catalog });
  const t = sim.ticket("Search results: honour includeArchived");
  patchTicket(sim.db, "human:me", t.id, { model: BOX });
  assert.equal(needsPlan(sim.c, sim.get(t.id)), true);
  const started = await sim.tick();
  assert.deepEqual(started, [], "the code ticket doesn't start on the small model unplanned");
  const plan = blockersOf(sim.db, t.id).find((b) => b.role === "planner");
  assert.ok(plan, "a plan ticket blocks it");
  assert.deepEqual(plan.labels, ["plan", `ticket:${t.id}`]);
  // The planner never runs on a small model, whatever its routes say.
  const r = routeForTicket({ ...sim.c, cfg: { ...sim.c.cfg, routes: { "*": [BOX, "claude/subscription/opus"] } } }, plan, () => null);
  assert.equal(r.route && `${r.route.harness}/${r.route.connection}/${r.route.model}`, "claude/subscription/opus");
  assert.equal(needsPlan(sim.c, sim.get(t.id)), false, "one plan at a time");
  // Once the plan is done, the ticket runs on the small model with it.
  sim.db
    .prepare("UPDATE tickets SET status = 'done', handoff = ? WHERE id = ?")
    .run("Files: src/search.ts, src/search.test.ts\nLines: 12\n\nChange: …", plan.id);
  assert.deepEqual(specOf(sim.db, t.id)?.files, ["src/search.ts", "src/search.test.ts"]);
  assert.equal(specOf(sim.db, t.id)?.lines, 12);
  assert.deepEqual(await sim.tick(), [t.id]);
});

test("a plan that says the work isn't for a small model moves it to a frontier model", async () => {
  sim = new Sim({ start: "2026-12-03T09:00:00Z", routes: { "*": [BOX, "claude/subscription/opus"] }, catalog });
  const t = sim.ticket("Loan renewals across three services");
  planned(sim, t.id, "Not for a small model: the permission check spans three services and needs a design call.", "propose");
  assert.match(planRefused(sim.db, t.id) ?? "", /three services/);
  await sim.tick();
  assert.ok(sim.get(t.id).labels.includes(ESCALATED));
  const r = routeForTicket(sim.c, sim.get(t.id), () => null);
  assert.equal(r.route?.model, "opus", "it falls through past the small model");
});

test("moving a ticket off small models clears a pinned small model and keeps it off them", () => {
  sim = new Sim({ start: "2026-12-03T09:00:00Z", routes: { "*": ["claude/subscription/opus"] }, catalog });
  const t = sim.ticket("Fix it");
  patchTicket(sim.db, "human:me", t.id, { model: BOX });
  const line = escalate(sim.db, t.id, BOX, "its change was blocked in review (round 1)");
  assert.match(line, /Moved to a frontier model[\s\S]*blocked in review/);
  const after = sim.get(t.id);
  assert.equal(after.model, null);
  assert.ok(after.labels.includes(ESCALATED));
  assert.equal(escalate(sim.db, t.id, BOX, "again"), "", "once");
  assert.equal(needsPlan(sim.c, after), false, "a ticket off small models isn't planned for one");
});

// ---- the code checks, on a real repo

function repo(): { dir: string; git: (...a: string[]) => string; base: string } {
  const dir = mkdtempSync(join(tmpdir(), "radar-small-"));
  dirs.push(dir);
  const git = (...a: string[]) => {
    const r = run("git", ["-C", dir, ...a]);
    if (!r.ok) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  writeFileSync(join(dir, "search.ts"), "export const a = 1;\n");
  writeFileSync(join(dir, "parser.ts"), "export const p = 1;\n");
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  git("switch", "-qc", "radar/search-include-archived");
  return { dir, git, base };
}
const spec = { text: "", files: ["search.ts", "test/"], lines: 4, from: "rd-plan" };
const ticket = { branch: "radar/search-include-archived" };

test("the checks pass a change on the ticket's branch, inside the plan's files and near its size", () => {
  const r = repo();
  writeFileSync(join(r.dir, "search.ts"), "export const a = 2;\n");
  r.git("commit", "-qam", "fix");
  assert.deepEqual(checkChange(r.dir, ticket, r.base, spec), []);
  // A detached checkout at the branch's own commit (how the hub checks out a worker machine's branch) is fine too.
  r.git("switch", "-q", "--detach");
  assert.deepEqual(checkChange(r.dir, ticket, r.base, spec), []);
});

test("commits on another branch are sent back, plan or no plan", () => {
  const r = repo();
  r.git("switch", "-qc", "someone-elses-pr");
  writeFileSync(join(r.dir, "search.ts"), "export const a = 2;\n");
  r.git("commit", "-qam", "fix");
  const problems = checkChange(r.dir, ticket, r.base, null);
  assert.equal(problems.length, 1);
  assert.match(problems[0] as string, /on the branch someone-elses-pr, not this ticket's branch radar\/search-include-archived/);
});

test("files outside the plan, or a change far bigger than planned, are sent back without a review", () => {
  const r = repo();
  writeFileSync(join(r.dir, "search.ts"), "export const a = 2;\n");
  writeFileSync(join(r.dir, "parser.ts"), Array.from({ length: 60 }, (_, i) => `export const p${i} = ${i};`).join("\n"));
  r.git("commit", "-qam", "overbuilt");
  const problems = checkChange(r.dir, ticket, r.base, spec);
  assert.equal(problems.length, 2);
  assert.match(problems[0] as string, /files the plan \(rd-plan\) doesn't name: parser\.ts/);
  assert.match(problems[1] as string, /the change is \d+ lines; the plan \(rd-plan\) expected about 4/);
});

test("a small model's run stopped at its time limit hands the ticket to a frontier model, at no attempt's cost", async () => {
  const { LocalWorkerApi, startInfo } = await import("../src/conductor/worker-api.ts");
  const { NO_USAGE } = await import("../src/harness/harness.ts");
  sim = new Sim({ start: "2026-12-03T09:00:00Z", routes: { "*": ["claude/subscription/opus"] }, catalog });
  const t = sim.ticket("Search results: honour includeArchived");
  patchTicket(sim.db, "human:me", t.id, { model: BOX });
  planned(sim, t.id, "Files: search.ts\nLines: 4\n\nChange: pass includeArchived through.");
  assert.deepEqual(await sim.tick(), [t.id]);
  const epoch = sim.get(t.id).claim_epoch;
  const wc = { db: sim.db, home: sim.w.home, cfg: sim.c.cfg, log: sim.c.log };
  // What it starts with: the plan, the checklist, and the time limit.
  const s = startInfo(wc, t.id, epoch, { cwd: sim.w.dir, inSlot: true, draftPath: "/d" });
  assert.equal(s.timeLimitMs, 25 * 60_000);
  assert.match(s.prompt + s.system, /## The plan \(rd-[a-z0-9]+\)[\s\S]*Files: search\.ts/);
  assert.match(s.system, /## Working on a small model\n[\s\S]*hand back at once/);
  const attempts = sim.get(t.id).attempts;
  const api = new LocalWorkerApi(wc, t.id, epoch);
  const end = {
    code: 143,
    why: "terminated",
    harnessError: "",
    stopped: "it ran longer than the 25 minutes a small model gets",
    stopKind: "time" as const,
    lastWords: "",
    steps: [],
    usage: NO_USAGE,
    model: null,
    ms: 25 * 60_000,
    cwd: null,
  };
  const { quick } = await api.ended(end);
  await api.finish({ ...end, quick });
  const after = sim.get(t.id);
  assert.equal(after.status, "todo");
  assert.ok(after.labels.includes(ESCALATED));
  assert.equal(after.attempts, attempts, "not the ticket's fault");
  assert.match(after.handoff ?? "", /Moved to a frontier model[\s\S]*time limit/);
});

test("a spec the lead writes into the brief is the plan: no planning run for a change too small to need one", async () => {
  sim = new Sim({ start: "2026-12-03T09:00:00Z", routes: { "*": ["claude/subscription/opus"] }, catalog });
  const t = sim.ticket("Docs: fix the testing skill's stale command");
  patchTicket(sim.db, "human:lead", t.id, {
    model: BOX,
    brief: "Replace `pnpm t` with `pnpm test` in the testing skill.\n\nFiles: skills/testing/SKILL.md\nLines: 2",
  });
  assert.deepEqual(specOf(sim.db, t.id)?.files, ["skills/testing/SKILL.md"]);
  assert.equal(needsPlan(sim.c, sim.get(t.id)), false);
  assert.deepEqual(await sim.tick(), [t.id], "it starts on the small model at once");
  assert.equal(blockersOf(sim.db, t.id).length, 0);
});
