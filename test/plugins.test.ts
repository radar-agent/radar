// Plugins (src/plugins/): a Claude Code plugin with `metadata.radar` is read, checked and used like Radar's own skills
// and roles. The fixture is the demo-video plugin from docs/plans/plugins.md; programs are fakes on PATH, so no test
// installs or runs anything real.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { roleSkills, skillsSection } from "../src/context/compile.ts";
import { listSkills, loadSkill } from "../src/context/skills.ts";
import * as services from "../src/data/tables/services.ts";
import { listLayered } from "../src/lib/layers.ts";
import { checkCtx } from "../src/plugins/context.ts";
import { readManifest } from "../src/plugins/manifest.ts";
import { findPlugin, pluginsDir, readAll } from "../src/plugins/plugins.ts";
import { checkPlugin } from "../src/plugins/requirements.ts";
import { roleNote, roleUse } from "../src/plugins/roles.ts";
import { satisfies } from "../src/plugins/semver.ts";
import { setRole } from "../src/roles/edit.ts";
import { loadRole } from "../src/roles/roles.ts";
import { type World, world } from "./helpers.ts";

const FIXTURE = join(import.meta.dirname, "fixtures", "plugins", "demo-video");

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

/** Puts a copy of the fixture (or `from`) in the home's plugins folder, as `radar plugin add` would. */
function install(name = "demo-video", from = FIXTURE): string {
  const dest = join(pluginsDir(w.home), name);
  cpSync(from, dest, { recursive: true });
  return dest;
}

/** A folder of fake programs, each a shell script, and a PATH of them and the system's sh and grep only, so nothing on
 *  this machine (its own python3) is found. */
function fakePath(programs: Record<string, string>): string {
  const sys = join(w.dir, "sys");
  if (!existsSync(sys)) {
    mkdirSync(sys);
    for (const p of ["/bin/sh", "/usr/bin/grep"]) symlinkSync(p, join(sys, p.split("/").pop() as string));
  }
  const dir = join(w.dir, `bin-${Object.keys(programs).join("-")}-${Object.values(programs).join("").length}`);
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(programs)) writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return `${dir}:${sys}`;
}

const FFMPEG7 = 'if [ "$1" = -version ]; then echo "ffmpeg version 7.1.1 Copyright"; else echo " V..... libx264 H.264"; fi';
const ALL = {
  ffmpeg: FFMPEG7,
  python3: 'echo "Python 3.12.1"',
  node: 'echo "v22.3.0"',
  npm: "exit 0",
  npx: "exit 0",
  uv: "exit 0",
  brew: "exit 0",
};
const ctx = (path: string, o: { harness?: string; interactive?: boolean } = {}) => ({
  ...checkCtx({ db: w.db, home: w.home, cfg: w.cfg }, { env: { PATH: path }, ...o }),
  platform: "darwin" as const,
});

test("version ranges as plugins write them", () => {
  assert.ok(satisfies("ffmpeg version 7.1.1", ">=7"));
  assert.ok(!satisfies("ffmpeg version 6.1", ">=7"));
  assert.ok(satisfies("Python 3.12.1", ">=3.9,<4.0"));
  assert.ok(!satisfies("Python 4.0.0", ">=3.9,<4.0"));
  assert.ok(satisfies("v22.3.0", ">=18"));
  assert.ok(satisfies("1.4.2", "^1.2"));
  assert.ok(!satisfies("2.0.0", "^1.2"));
  assert.ok(satisfies("0.2.5", "^0.2.3") && !satisfies("0.3.0", "^0.2.3"));
  assert.ok(satisfies("1.2.9", "~1.2.3") && !satisfies("1.3.0", "~1.2.3"));
  assert.ok(satisfies("3.11", "~=3.9") && !satisfies("4.0", "~=3.9"));
  assert.ok(satisfies("7.4.0", "7.x") && satisfies("7.4.0", "7") && !satisfies("8.0", "7.x"));
  assert.ok(satisfies("1.0.0", "<1 || >=1.0.0"));
  assert.throws(() => satisfies("1", ">=banana"));
});

test("the demo-video plugin reads as written: its skill, role, MCP server and command, with no problems that stop it", () => {
  const root = install();
  const p = findPlugin(w.home, "demo-video");
  assert.ok(p);
  assert.equal(p.root, root);
  assert.equal(p.kind, "plugin");
  assert.equal(p.format, "claude");
  assert.equal(p.version, "1.2.0");
  assert.deepEqual(
    p.problems.filter((x) => x.level === "error"),
    [],
  );
  assert.deepEqual(
    p.skills.map((s) => s.name),
    ["demo-video:demo-video"],
  );
  assert.match(
    p.skills[0]?.description ?? "",
    /^Record a product walkthrough with Playwright and build/,
    "a folded description reads as one line",
  );
  assert.deepEqual(
    p.roles.map((r) => r.name),
    ["demo-video:narrator"],
  );
  assert.deepEqual(
    p.servers.map((s) => s.name),
    ["plugin_demo-video_tts"],
    "named as Claude Code names a plugin's server",
  );
  assert.deepEqual(p.bin, ["demo-video"]);
  assert.deepEqual(p.manifest.radar.outputs, ["file"]);
});

test("what's wrong with a manifest comes back as problems: an error stops it, a warning is read anyway", () => {
  const m = readManifest(
    JSON.stringify({
      name: "Demo Video",
      engines: { radar: ">=banana" },
      mystery: 1,
      metadata: { radar: { programs: [{ name: "ffmpeg", version: ">=7" }], harness: ["telepathy"], attended: true } },
    }),
    "plugin.json",
    "demo",
  );
  const says = m.problems.map((p) => `${p.level}: ${p.says}`);
  assert.ok(
    says.some((s) => /^error: name "Demo Video" isn't lowercase/.test(s)),
    says.join("\n"),
  );
  assert.ok(says.some((s) => /^error: engines\.radar: can't read the range/.test(s)));
  assert.ok(says.some((s) => /^warning: mystery isn't a plugin\.json field/.test(s)));
  assert.ok(
    says.some((s) => /^error: metadata\.radar\/harness/.test(s)),
    "an ability Radar doesn't know",
  );
  assert.ok(says.some((s) => /^warning: .*a version without versionFrom isn't checked/.test(s)));
  assert.equal(m.radar.attended, true, "what reads is kept beside a field that doesn't");
  assert.deepEqual(m.radar.harness, undefined);
  assert.match(readManifest("{nope", "plugin.json", "x").problems[0]?.says ?? "", /isn't JSON/);
  assert.match(readManifest("{}", "plugin.json", "x").problems[0]?.says ?? "", /has no name/);
});

test("each SKILL.md is held to Agent Skills: a missing name takes the folder's, a missing description stops it", () => {
  const root = install();
  writeFileSync(join(root, "skills", "demo-video", "SKILL.md"), "---\ndescription: Make a demo video.\n---\nDo it.\n");
  mkdirSync(join(root, "skills", "trim"));
  writeFileSync(join(root, "skills", "trim", "SKILL.md"), "Trim the video.\n");
  const p = findPlugin(w.home, "demo-video");
  const says = (p?.problems ?? []).map((x) => `${x.level}: ${x.where}: ${x.says}`);
  assert.ok(
    says.some((s) => /^warning: .*demo-video\/SKILL\.md: has no name: Radar takes its folder's \(demo-video\)/.test(s)),
    says.join("\n"),
  );
  assert.ok(says.some((s) => /^error: .*trim\/SKILL\.md: has no frontmatter/.test(s)));
  assert.deepEqual(
    p?.skills.map((s) => s.name),
    ["demo-video:demo-video", "demo-video:trim"],
  );
});

test("check: each requirement is ready, installable (the steps Radar would run) or unavailable (and how to get it)", () => {
  install();
  const p = findPlugin(w.home, "demo-video");
  assert.ok(p);

  // Nothing installed but brew: ffmpeg and the runtimes are installable with the person's OK, the rest waits on them.
  const bare = checkPlugin(ctx(fakePath({ brew: "exit 0" })), p);
  const line = (kind: string) =>
    bare.findings.filter((f) => f.kind === kind).map((f) => `${f.status}: ${f.what}${f.fix ? ` (${f.fix})` : ""}`);
  assert.deepEqual(line("program"), ["installable: ffmpeg isn't on PATH (brew install ffmpeg (with your OK))"]);
  assert.deepEqual(line("runtime"), [
    "installable: python3 isn't on PATH (brew install python (with your OK))",
    "installable: node isn't on PATH (brew install node (with your OK))",
  ]);
  assert.deepEqual(line("node"), ["unavailable: its Node packages need npm (install npm)"]);
  assert.equal(line("python")[0], "installable: its Python packages need uv: uv isn't on PATH (brew install uv (with your OK))");
  assert.equal(bare.status, "unavailable");
  assert.deepEqual(
    bare.steps.filter((s) => s.system).map((s) => s.argv.join(" ")),
    ["brew install uv", "brew install python", "brew install node", "brew install ffmpeg"],
  );

  // An old ffmpeg, and one without libx264.
  const old = checkPlugin(ctx(fakePath({ ...ALL, ffmpeg: 'echo "ffmpeg version 6.1"' })), p);
  assert.match(old.findings.find((f) => f.kind === "program")?.what ?? "", /^ffmpeg is 6\.1, it needs >=7$/);
  const no264 = checkPlugin(ctx(fakePath({ ...ALL, ffmpeg: 'if [ "$1" = -version ]; then echo "ffmpeg version 7.1"; fi' })), p);
  const f = no264.findings.find((x) => x.kind === "program");
  assert.equal(f?.status, "unavailable");
  assert.equal(f?.what, "ffmpeg needs libx264", "the plugin's own words");

  // Everything on PATH: what's left is installing into its data folder, which needs no OK.
  const ready = checkPlugin(ctx(fakePath(ALL)), p);
  assert.equal(ready.status, "installable");
  assert.deepEqual(
    ready.findings.filter((x) => x.status !== "ready").map((x) => x.kind),
    ["node", "python", "setup", "setup"],
  );
  assert.ok(ready.steps.every((s) => !s.system));
  const data = join(w.home.root, "plugins-data", "demo-video");
  assert.deepEqual(
    ready.steps.map((s) => [s.argv.join(" "), s.cwd]),
    [
      ["npm ci --ignore-scripts", data],
      [`uv sync --project ${p.root} --no-install-project`, data],
      ["npx playwright install chromium", data],
      [`python3 ${p.root}/skills/demo-video/scripts/fetch_brand.py`, data],
    ],
  );
  assert.deepEqual(ready.steps[2]?.env, { PLAYWRIGHT_BROWSERS_PATH: `${data}/ms-playwright` });
  assert.equal(ready.skills[0]?.attended, true);

  // Not on Windows.
  const win = checkPlugin({ ...ctx(fakePath(ALL)), platform: "win32" }, p);
  assert.equal(win.findings.find((x) => x.kind === "platform")?.status, "unavailable");
});

test("a skill's own needs (metadata.radar.skills.<name>) add to the plugin's, for that skill only", () => {
  const root = install();
  mkdirSync(join(root, "skills", "captions"));
  writeFileSync(join(root, "skills", "captions", "SKILL.md"), "---\nname: captions\ndescription: Caption a video.\n---\nCaption it.\n");
  const file = join(root, ".claude-plugin", "plugin.json");
  const m = JSON.parse(readFileSync(file, "utf8"));
  m.metadata.radar = { skills: { "demo-video": { programs: m.metadata.radar.programs }, captions: { services: { linear: "write" } } } };
  writeFileSync(file, JSON.stringify(m));
  const p = findPlugin(w.home, "demo-video");
  assert.ok(p);
  const r = checkPlugin(ctx(fakePath({ ...ALL, ffmpeg: "exit 1" })), p);
  const skill = (n: string) => r.skills.find((s) => s.name === `demo-video:${n}`);
  assert.deepEqual(
    skill("demo-video")?.findings.map((f) => f.kind),
    ["program"],
  );
  assert.deepEqual(
    skill("captions")?.findings.map((f) => `${f.status}: ${f.what}`),
    ["unavailable: linear isn't connected"],
  );
  services.table.insert(w.db, { id: "linear", status: "connected", updated_at: 1, settings: '{"options":{"access":"read"}}' });
  const r2 = checkPlugin(ctx(fakePath(ALL)), p);
  assert.match(r2.skills.find((s) => s.name === "demo-video:captions")?.findings[0]?.what ?? "", /read-only for agents/);
  services.table.patch(w.db, { id: "linear" }, { settings: "{}" });
  assert.equal(checkPlugin(ctx(fakePath(ALL)), p).skills.find((s) => s.name === "demo-video:captions")?.findings[0]?.status, "ready");
});

test("a harness ability is checked against each adapter's supports: artifacts only on Claude Code's own UI", () => {
  const root = install();
  const file = join(root, ".claude-plugin", "plugin.json");
  writeFileSync(
    file,
    JSON.stringify({ name: "demo-video", metadata: { radar: { harness: ["artifacts"], outputs: ["artifact", "file"] } } }),
  );
  const p = findPlugin(w.home, "demo-video");
  assert.ok(p);
  const on = (harness: string, interactive: boolean) =>
    checkPlugin(ctx(fakePath(ALL), { harness, interactive }), p).findings.find((f) => f.kind === "harness");
  assert.equal(on("pi", true)?.status, "unavailable");
  assert.match(on("pi", true)?.what ?? "", /needs artifacts, which pi can't give/);
  assert.equal(on("claude", false)?.status, "unavailable", "a headless Claude Code run has no artifacts");
  assert.equal(on("claude", true)?.status, "ready");
});

test("a plugin's skills and roles are layers: <plugin>:<name>, under your home's and over Radar's own", () => {
  install();
  const skills = listSkills(w.home).map((s) => s.name);
  assert.ok(skills.includes("demo-video:demo-video"));
  assert.ok(skills.includes("handoff"), "Radar's own are still there");
  assert.match(
    loadSkill(w.db, w.home, "demo-video:demo-video", { actor: "agent:coder", role: "coder", ticket: null }).body,
    /^# Demo video/,
  );

  // The plugin's agent is a role, Claude Code's tool names read as Radar's and one Radar doesn't give passed over.
  const narrator = loadRole(w.home, "demo-video:narrator");
  assert.deepEqual(narrator.tools, ["read", "write", "bash", "find"]);
  assert.equal(narrator.kind, "worker");
  assert.match(narrator.body, /^You write the narration/);
  assert.ok(listLayered(w.home, "roles", { ext: ".md" }).some((r) => r.name === "demo-video:narrator" && r.layer === "plugin"));

  // A role that names the plugin sees every skill it has; one that doesn't, none.
  assert.deepEqual(
    roleSkills(w.home, { skills: ["handoff"], plugins: ["demo-video"] }).map((s) => s.name),
    ["demo-video:demo-video", "handoff"],
  );
  assert.deepEqual(
    roleSkills(w.home, { skills: ["handoff"] }).map((s) => s.name),
    ["handoff"],
  );
  assert.match(
    skillsSection(w.home, { skills: [], plugins: ["demo-video"] }),
    /### Skill: demo-video[\s\S]*radar plugin run demo-video record/,
  );

  // Your copy of a plugin's role overrides it, as for a built-in one.
  mkdirSync(w.home.roles, { recursive: true });
  writeFileSync(join(w.home.roles, "demo-video:narrator.md"), "---\ndescription: Mine.\ntools: [read]\n---\nMy narrator.\n");
  assert.deepEqual(loadRole(w.home, "demo-video:narrator").tools, ["read"]);
});

test("a skill on its own, dropped in the plugins folder, is a plugin of one under its own name", () => {
  const dir = join(pluginsDir(w.home), "retro");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "SKILL.md"),
    "---\nname: retro\ndescription: Write the team's retro.\ncompatibility: Needs Linear.\n---\nWrite it.\n",
  );
  const all = readAll(w.home);
  assert.deepEqual(
    all.plugins.map((p) => [p.name, p.kind, p.skills.map((s) => s.name)]),
    [["retro", "skill", ["retro"]]],
  );
  assert.ok(listSkills(w.home).some((s) => s.name === "retro" && s.path === dir));
  assert.deepEqual(
    roleSkills(w.home, { skills: [], plugins: ["retro"] }).map((s) => s.name),
    ["retro"],
  );
  const r = checkPlugin(ctx(fakePath(ALL)), all.plugins[0] as NonNullable<(typeof all.plugins)[0]>);
  assert.equal(r.status, "ready", "its compatibility is shown, not checked");
  assert.equal(r.skills[0]?.compatibility, "Needs Linear.");
});

test("two plugins with one name: the second is passed over, and said", () => {
  install();
  install("demo-video-copy");
  const all = readAll(w.home);
  assert.deepEqual(
    all.plugins.map((p) => p.name),
    ["demo-video"],
  );
  assert.deepEqual(
    all.duplicates.map((d) => d.name),
    ["demo-video"],
  );
});

test("a role that uses a plugin says whether it's ready, and what a missing tool or plugin means", () => {
  install();
  const file = join(pluginsDir(w.home), "demo-video", ".claude-plugin", "plugin.json");
  writeFileSync(file, JSON.stringify({ name: "demo-video", metadata: { radar: { harness: ["artifacts"] } } }));
  setRole(w.db, w.home, "human:me", "writer", { plugins: ["demo-video", "nowhere"] });
  const role = loadRole(w.home, "writer");
  assert.deepEqual(role.plugins, ["demo-video", "nowhere"]);
  const u = roleUse(ctx(fakePath(ALL), { harness: "claude", interactive: true }), w.home, role);
  assert.deepEqual(
    u.items.map((i) => [i.name, i.status]),
    [
      ["demo-video", "unavailable"],
      ["nowhere", "unavailable"],
    ],
  );
  assert.match(u.items[0]?.why.join(" ") ?? "", /needs the artifacts tool, which writer doesn't have/);
  assert.match(u.items[1]?.why.join(" ") ?? "", /isn't installed/);
  assert.match(
    roleNote({ db: w.db, home: w.home }, "writer") ?? "",
    /^From plugins: demo-video unavailable: .*nowhere unavailable: isn't installed/,
  );
  assert.equal(roleNote({ db: w.db, home: w.home }, "coder"), null, "a role that uses no plugin says nothing");
});

test("an agent adding a plugin to a role asks the person, like adding an MCP server", () => {
  install();
  const r = setRole(w.db, w.home, "agent:lead", "writer", { plugins: ["demo-video"] });
  assert.deepEqual(r.pending, { plugins: ["demo-video"] });
  assert.deepEqual(loadRole(w.home, "writer").plugins, []);
});

test("radar plugin list and check, from the command line", () => {
  install();
  const radar = (...args: string[]) =>
    execFileSync(process.execPath, [join(import.meta.dirname, "../src/cli/main.ts"), ...args], {
      env: { ...process.env, RADAR_HOME: w.home.root, PATH: fakePath({ ...ALL, claude: "exit 0" }) },
      encoding: "utf8",
    });
  assert.match(radar("plugin", "list"), /^\+ demo-video\s+installable\s+1 skill\s+Build a branded product demo video/m);
  const check = radar("plugin", "check", "demo-video");
  assert.match(check, /^demo-video 1\.2\.0 \(a plugin\): installable$/m);
  assert.match(check, /^ {2}✓ ffmpeg >=7$/m);
  assert.match(check, /^Skill demo-video:demo-video: installable \(needs the person there\)$/m);
  assert.match(check, /^To make it ready, Radar would run:$/m);
  assert.match(check, /^Roles: demo-video:narrator$/m);
  assert.match(check, /^ {2}✓ its MCP servers \(tts\)$/m, "Claude Code takes MCP servers");
  assert.match(radar("role", "show", "demo-video:narrator"), /^demo-video:narrator \(worker, from a plugin\)/);
  assert.equal(JSON.parse(radar("plugin", "check", "demo-video", "--json")).plugin, "demo-video");
});

test("a plugin's role uses its own plugin's skills, and your change to it is your copy, in Radar's format", () => {
  install();
  const narrator = loadRole(w.home, "demo-video:narrator");
  assert.deepEqual(narrator.plugins, ["demo-video"]);
  assert.deepEqual(
    roleSkills(w.home, narrator).map((s) => s.name),
    ["demo-video:demo-video"],
  );
  setRole(w.db, w.home, "human:me", "demo-video:narrator", { description: "Narrates demos, in our voice." });
  const mine = readFileSync(join(w.home.roles, "demo-video:narrator.md"), "utf8");
  assert.match(mine, /^tools: \[read, write, bash, find\]$/m);
  assert.match(mine, /^plugins: \[demo-video\]$/m);
  assert.doesNotMatch(mine, /^(name|model):/m);
  assert.equal(loadRole(w.home, "demo-video:narrator").description, "Narrates demos, in our voice.");
});
