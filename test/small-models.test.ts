// Code on small models (src/conductor/small.ts): a frontier model plans first, code checks run before any review, and
// the work moves to a frontier model early.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { routeForTicket } from "../src/conductor/conductor.ts";
import { checkChange, escalate, inScope, needsPlan, planRefused, specFiles, specOf } from "../src/conductor/small.ts";
import { ESCALATED, isSmall } from "../src/harness/pick.ts";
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
  const p = createTicket(s.db, "radar", { title: `Plan: ${id}`, repo: "clone", stage: "plan", labels: ["plan", `ticket:${id}`] });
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
  const plan = blockersOf(sim.db, t.id).find((b) => b.stage === "plan");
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

/** A real repo, for the code checks. */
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

test("a plan's paths written from a folder below the repo's root still name the repo's files", () => {
  const file = "apps/web/src/domains/facility/forms/user.form.ts";
  assert.ok(inScope(file, ["domains/facility/forms/user.form.ts"]), "a file, from the app's src/");
  assert.ok(inScope(file, ["domains/facility/"]), "a folder");
  assert.ok(inScope(file, ["domains/**/*.form.ts"]), "a glob");
  assert.ok(inScope(file, ["./apps/web/src/domains/facility/forms/user.form.ts"]), "from the root, with ./");
  assert.ok(inScope(file, ["apps/web/"]), "a folder from the root");
  assert.ok(!inScope(file, ["user.form.ts"]), "a bare file name matches only at the root");
  assert.ok(!inScope(file, ["facility/forms/user.ts"]), "a different file");
  assert.ok(!inScope(file, ["mains/facility/forms/user.form.ts"]), "only at a folder boundary");
  assert.ok(!inScope(file, ["src/"]), "a folder with no folder in it is from the root");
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
  assert.ok(sim.queued(t.id), "its run wants the next worker");
  assert.ok(after.labels.includes(ESCALATED));
  assert.equal(after.attempts, attempts, "not the ticket's fault");
  assert.match(after.handoff ?? "", /Moved to a frontier model[\s\S]*time limit/);
});

test("a spec's file list is read however it's written: a qualified heading, a list under it, notes beside each path", () => {
  const files = (text: string) => specFiles(text);
  // The heading's parenthetical is about the list, not in it; the paths are the items under it.
  const listed = [
    "Change: filter the search by owner.",
    "",
    "Files (full repo-relative paths; one per line, tests included):",
    "- `src/search/query.ts` (new: the owner filter)",
    "- src/search/query.test.ts: cases for each owner",
    "",
    "- src/i18n/en.json, src/i18n/fr.json",
    "  both gain the filter's label; nothing else in i18n/ changes",
    "* `docs/search/`",
    "Lines: 80",
  ].join("\n");
  assert.deepEqual(files(listed), [
    "src/search/query.ts",
    "src/search/query.test.ts",
    "src/i18n/en.json",
    "src/i18n/fr.json",
    "docs/search/",
  ]);
  // A bare `Files:` heading over a list takes every item, not the first one with its bullet.
  assert.deepEqual(files("Files:\n- search.ts\n- test/search.test.ts\n\nTest: the archived case"), ["search.ts", "test/search.test.ts"]);
  // The one-line form, bold, a Markdown heading and a numbered list all read the same.
  assert.deepEqual(files("Files: search.ts, `test/`\nLines: 4"), ["search.ts", "test/"]);
  assert.deepEqual(files("**Files:** search.ts parser.ts"), ["search.ts", "parser.ts"]);
  assert.deepEqual(files("## Files to change\n\n1. search.ts\n2. src/**/*.test.ts"), ["search.ts", "src/**/*.test.ts"]);
  // No file list is no spec: a heading with only prose under it checks nothing, rather than everything.
  assert.deepEqual(files("Files: see the plan below.\n\nIt touches the search module."), []);
  assert.deepEqual(files("Fix the search. Profiles are in src/profile.ts."), []);

  // End to end: a change inside the listed files passes the scope check; one outside it still doesn't.
  const r = repo();
  writeFileSync(join(r.dir, "search.ts"), "export const a = 2;\n");
  r.git("commit", "-qam", "fix");
  const brief = { text: "", lines: null, from: "rd-x's brief" };
  assert.deepEqual(checkChange(r.dir, ticket, r.base, { ...brief, files: files("Files (one per line):\n- search.ts\n- test/") }), []);
  const strayed = checkChange(r.dir, ticket, r.base, { ...brief, files: files("Files (one per line):\n- parser.ts") });
  assert.match(strayed[0] as string, /doesn't name: search\.ts\. Undo those changes; the plan lists parser\.ts/);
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

test("an accepted proposal outranks the plan it argued against, until a plan or brief is written after it", async () => {
  sim = new Sim({ start: "2026-12-18T09:00:00Z", routes: { "*": ["claude/subscription/opus"] }, catalog });
  const t = sim.ticket("Auth: route sign-ins to the tested provider");
  patchTicket(sim.db, "human:lead", t.id, { brief: "Route sign-ins through the provider.\n\nFiles: src/auth/route.ts\nLines: 20" });
  assert.equal(specOf(sim.db, t.id)?.superseded, undefined);
  assert.deepEqual(await sim.tick(), [t.id]);
  sim.end(t.id, { propose: "The change needs the admin copy and integration tests too: 31 files outside the plan." });
  sim.advance("5m");
  sim.accept(t.id, "the wider scope is right");
  const spec = specOf(sim.db, t.id);
  assert.equal(spec?.superseded, true, "the worker's accepted case outranks the plan's files");
  const r = repo();
  writeFileSync(join(r.dir, "parser.ts"), "export const p = 2;\n");
  r.git("commit", "-qam", "outside the plan");
  assert.deepEqual(checkChange(r.dir, ticket, r.base, { ...(spec as NonNullable<typeof spec>), files: ["search.ts"] }), []);
  // The lead writes the plan again: it holds once more.
  sim.advance("1m");
  patchTicket(sim.db, "agent:lead", t.id, { brief: "Route sign-ins, with the admin copy.\n\nFiles: src/auth/\nLines: 200" });
  assert.equal(specOf(sim.db, t.id)?.superseded, undefined);
});
