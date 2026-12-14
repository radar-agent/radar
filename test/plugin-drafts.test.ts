// Plugins Radar makes itself (src/plugins/drafts.ts): a draft any agent writes, which runs nothing until the lead (or
// the person) releases its last commit; after that each release shows what changed before it moves.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { skillOrigins } from "../src/context/skills.ts";
import { draftDir, newDraft, releaseDraft } from "../src/plugins/drafts.ts";
import { findPlugin, pluginsDir, setBuiltInDir } from "../src/plugins/plugins.ts";
import { addStaged, stage } from "../src/plugins/sources.ts";
import { decide } from "../src/policy/policy.ts";
import { loadRole } from "../src/roles/roles.ts";
import { g, type World, world } from "./helpers.ts";

const FIXTURE = join(import.meta.dirname, "fixtures", "plugins", "demo-video");
let w: World;
beforeEach(() => {
  w = world();
  setBuiltInDir(join(w.dir, "no-built-in-plugins"));
});
afterEach(() => {
  setBuiltInDir(null);
  w.cleanup();
});

const GIT_AS = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"];
const commit = (dir: string, msg: string) => {
  g(dir, "add", "-A");
  g(dir, ...GIT_AS, "commit", "--quiet", "-m", msg);
};

test("a draft starts as a plugin with one skill, committed; it isn't in use until it's released", () => {
  const dir = newDraft(w, "agent:worker-rd-1", "uptime-chart", "A weekly chart of a site's uptime.");
  assert.equal(dir, draftDir(w.home, "uptime-chart"));
  assert.equal(g(dir, "status", "--porcelain"), "");
  assert.equal(findPlugin(w.home, "uptime-chart"), null);
  assert.throws(() => newDraft(w, "agent:lead", "uptime-chart", "again"), /already a draft uptime-chart/);
  assert.throws(() => newDraft(w, "agent:lead", "Bad Name", "x"), /lowercase/);
  assert.throws(() => newDraft(w, "agent:lead", "empty", " "), /needs a description/);
});

test("the lead releases a draft's last commit: what isn't committed stays out, and the plugin is made by Radar", () => {
  const dir = newDraft(w, "agent:worker-rd-1", "uptime-chart", "A weekly chart of a site's uptime.");
  mkdirSync(join(dir, "skills", "uptime-chart", "scripts"), { recursive: true });
  writeFileSync(join(dir, "skills", "uptime-chart", "scripts", "chart.py"), "print('chart')\n");
  commit(dir, "Add the chart script");
  writeFileSync(join(dir, "notes.txt"), "not committed\n");
  mkdirSync(join(dir, "node_modules", "x"), { recursive: true });

  assert.throws(() => releaseDraft(w, "agent:worker-rd-1", "uptime-chart"), /your lead's \(today, Radar\) or the person's/);
  const r = releaseDraft(w, "agent:lead", "uptime-chart");
  assert.equal(r.kind, "added");
  assert.deepEqual(r.dirty, ["notes.txt"], "node_modules is ignored by the draft's git");
  const p = findPlugin(w.home, "uptime-chart");
  assert.equal(p?.origin, "made by Radar");
  assert.ok(existsSync(join(p?.root ?? "", "skills", "uptime-chart", "scripts", "chart.py")));
  assert.ok(!existsSync(join(p?.root ?? "", "notes.txt")));
  assert.ok(!existsSync(join(p?.root ?? "", "node_modules")));
  assert.equal(skillOrigins(w.db, w.home).find((s) => s.name === "uptime-chart:uptime-chart")?.origin, "made by Radar");
});

test("a later release shows what changed, and moves only with --yes; the person's own plugin is never replaced", () => {
  const dir = newDraft(w, "agent:lead", "uptime-chart", "A weekly chart of a site's uptime.");
  releaseDraft(w, "human:me via lead", "uptime-chart");
  assert.equal(releaseDraft(w, "agent:lead", "uptime-chart").kind, "unchanged");

  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "bin", "uptime-chart"), "#!/bin/sh\necho chart\n");
  commit(dir, "Add a command");
  const shown = releaseDraft(w, "agent:lead", "uptime-chart");
  assert.equal(shown.kind, "changes");
  assert.ok(shown.kind === "changes" && shown.change.runs.some((x) => x.includes("bin/uptime-chart")), "a file that runs is called out");
  assert.equal(findPlugin(w.home, "uptime-chart")?.bin.length, 0, "nothing moved yet");
  const moved = releaseDraft(w, "agent:lead", "uptime-chart", { yes: true });
  assert.ok(moved.kind === "changes" && moved.applied);
  assert.deepEqual(findPlugin(w.home, "uptime-chart")?.bin, ["uptime-chart"]);
  assert.equal(findPlugin(w.home, "uptime-chart")?.origin, "made by Radar");

  addStaged(w, "human:me", stage(w.home, FIXTURE));
  assert.throws(() => newDraft(w, "agent:lead", "demo-video", "x"), /already a plugin demo-video \(added\)/);
});

test("agents write drafts, and nothing else of Radar's plugins", () => {
  const coder = loadRole(w.home, "coder");
  const write = (p: string) => decide({ tool: "write", name: "Write", input: { file_path: p }, cwd: w.dir }, coder, w.home);
  assert.equal(write(join(draftDir(w.home, "uptime-chart"), "skills", "uptime-chart", "SKILL.md")).allow, true);
  assert.equal(write(join(pluginsDir(w.home), "uptime-chart", "SKILL.md")).allow, false);
  const refused = write(join(w.home.root, "config.json"));
  assert.match(refused.allow ? "" : refused.reason, /plugins-drafts\//);
  const lead = loadRole(w.home, "lead");
  const bash = (command: string) => decide({ tool: "bash", name: "Bash", input: { command }, cwd: w.dir }, lead, w.home).allow;
  assert.equal(bash("radar plugin release uptime-chart --yes"), true);
  assert.equal(bash("radar plugin draft uptime-chart --description 'x'"), true);
  assert.equal(bash("radar plugin add ~/.radar/plugins-drafts/uptime-chart"), false, "add stays the person's, even from a draft");
});
