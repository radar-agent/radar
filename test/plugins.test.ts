// Plugins (src/plugins/): a Claude Code plugin with `metadata.radar` is read, checked and used like Radar's own skills
// and roles. The fixture is the demo-video plugin from docs/plans/plugins.md; programs are fakes on PATH, so no test
// installs or runs anything real.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { Ctx } from "../src/cli/context.ts";
import { roleSkills, skillsSection } from "../src/context/compile.ts";
import { listSkills, loadSkill } from "../src/context/skills.ts";
import * as services from "../src/data/tables/services.ts";
import { listLayered } from "../src/lib/layers.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { actionLines } from "../src/plugins/advice.ts";
import { binOwners, syncBin } from "../src/plugins/bin.ts";
import { checkText } from "../src/plugins/cli/check.ts";
import { setSetting, settingValues } from "../src/plugins/config.ts";
import { checkCtx } from "../src/plugins/context.ts";
import { setupProblems } from "../src/plugins/health.ts";
import { installPlugin } from "../src/plugins/install.ts";
import { readManifest } from "../src/plugins/manifest.ts";
import { pluginServers } from "../src/plugins/mcp.ts";
import { findPlugin, pluginsDir, readAll, setBuiltInDir } from "../src/plugins/plugins.ts";
import { checkPlugin } from "../src/plugins/requirements.ts";
import { roleNote, roleUse } from "../src/plugins/roles.ts";
import { pluginEnv, resolveCommand } from "../src/plugins/run.ts";
import { satisfies } from "../src/plugins/semver.ts";
import { decide } from "../src/policy/policy.ts";
import { setRole } from "../src/roles/edit.ts";
import { loadRole } from "../src/roles/roles.ts";
import { type World, world } from "./helpers.ts";

const FIXTURE = join(import.meta.dirname, "fixtures", "plugins", "demo-video");

// A check reads which harnesses are installed here (on PATH). This file's always has Claude Code, wherever it runs, so
// what a plugin needs of a harness reads the same on a machine without one (CI).
const harnessBin = mkdtempSync(join(tmpdir(), "radar-test-harness-"));
writeFileSync(join(harnessBin, "claude"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
process.env.PATH = `${harnessBin}${delimiter}${process.env.PATH ?? ""}`;

let w: World;
// Radar's built-in plugins are left out here, so each test sees only the plugins it puts in (test/plugin-origins.test.ts
// has them). Commands run as their own process still see them.
beforeEach(() => {
  w = world();
  setBuiltInDir(join(w.dir, "no-built-in-plugins"));
});
afterEach(() => {
  setBuiltInDir(null);
  w.cleanup();
});

/** Puts a copy of the fixture (or `from`) in the home's plugins folder, as `radar plugin add` would. */
function install(name = "demo-video", from = FIXTURE): string {
  const dest = join(pluginsDir(w.home), name);
  cpSync(from, dest, { recursive: true });
  return dest;
}

/** A folder of fake programs, each a shell script, and a PATH of them and a few of the system's basics (sh, grep, mkdir), so nothing on
 *  this machine (its own python3) is found. */
function fakePath(programs: Record<string, string>): string {
  const sys = join(w.dir, "sys");
  if (!existsSync(sys)) {
    mkdirSync(sys);
    for (const p of ["/bin/sh", "/usr/bin/grep", "/bin/mkdir", "/bin/chmod", "/usr/bin/dirname", "/bin/cat"])
      symlinkSync(p, join(sys, p.split("/").pop() as string));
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
  assert.deepEqual(old.steps.find((x) => x.system)?.argv, ["brew", "upgrade", "ffmpeg"], "an older one is upgraded, not installed again");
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
  assert.match(radar("plugin", "list"), /^\+ demo-video\s+added\s+installable\s+1 skill\s+Build a branded product demo video/m);
  const check = radar("plugin", "check", "demo-video");
  assert.match(check, /^demo-video 1\.2\.0 \(a plugin\): installable$/m);
  assert.match(check, /^ {2}✓ ffmpeg >=7$/m);
  assert.match(check, /^Skill demo-video:demo-video: installable \(needs the person there\)$/m);
  assert.match(check, /^What to do:$/m);
  assert.match(check, /^ {2}you or Radar: radar plugin install demo-video {3}\(into its data folder: its Node packages, /m);
  assert.match(check, /^radar plugin install runs, in order:$/m);
  assert.match(check, /^Roles: demo-video:narrator$/m);
  assert.match(check, /^ {2}✓ its MCP servers \(tts\)$/m, "Claude Code takes MCP servers");
  assert.match(radar("role", "show", "demo-video:narrator"), /^demo-video:narrator \(worker, from a plugin you added\)/);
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

/** Fake installers that do what the real ones leave behind, in the folder they run in. */
const INSTALLERS = {
  ...ALL,
  python3: 'if [ "$1" = --version ]; then echo "Python 3.12.1"; else mkdir -p brand && echo "{}" > brand/fonts.json; fi',
  npm: 'test -f package.json && test -f package-lock.json && mkdir -p node_modules/.bin && echo "$@" > npm-args',
  npx: 'mkdir -p "$PLAYWRIGHT_BROWSERS_PATH"',
  uv: 'mkdir -p "$UV_PROJECT_ENVIRONMENT/bin" && echo "$@" > uv-args',
};

test("install: packages and setup go into the plugin's data folder, each once; a program for the machine waits for the person", () => {
  install();
  const { ffmpeg: _, ...noFfmpeg } = INSTALLERS;
  const env = {
    PATH: fakePath({
      ...noFfmpeg,
      brew: `printf '#!/bin/sh\\n${FFMPEG7.replace(/'/g, "")}\\n' > "$(dirname "$0")/ffmpeg"; chmod +x "$(dirname "$0")/ffmpeg"; echo "$@" > "$(dirname "$0")/brew-args"`,
    }),
  };
  const c = { db: w.db, home: w.home, cfg: w.cfg };
  assert.throws(() => installPlugin(c, "agent:worker-rd-1", "demo-video", { env }), /the person's or Radar's/);
  assert.throws(() => installPlugin(c, "agent:lead", "demo-video", { env, programs: true }), /the person's/);

  const r = installPlugin(c, "agent:lead", "demo-video", { env });
  const data = join(w.home.root, "plugins-data", "demo-video");
  assert.deepEqual(
    r.ran.map((x) => [x.step.title, x.ok]),
    [
      ["install its Node packages", true],
      ["install its Python packages", true],
      ["npx playwright install chromium", true],
      [`python3 ${join(pluginsDir(w.home), "demo-video", "skills", "demo-video", "scripts", "fetch_brand.py")}`, true],
    ],
  );
  assert.deepEqual(
    r.skipped.map((s) => s.argv.join(" ")),
    ["brew install ffmpeg"],
    "the lead doesn't install programs",
  );
  assert.equal(readFileSync(join(data, "npm-args"), "utf8").trim(), "ci --ignore-scripts");
  assert.ok(
    existsSync(join(data, ".venv", "bin")) && existsSync(join(data, "ms-playwright")) && existsSync(join(data, "brand", "fonts.json")),
  );
  assert.equal(r.after.status, "installable");
  assert.deepEqual(actionLines(r.after), [
    "you: radar plugin install demo-video --programs   (runs brew install ffmpeg, for the whole machine)",
  ]);

  const again = installPlugin(c, "human:me", "demo-video", { env, programs: true });
  assert.deepEqual(
    again.ran.map((x) => x.step.argv.join(" ")),
    ["brew install ffmpeg"],
    "the rest is done, by its stamps and files",
  );
  assert.equal(again.after.status, "ready");
  assert.deepEqual(actionLines(again.after), []);
});

test("install: a step that fails stops the rest and says what it printed", () => {
  install();
  const env = { PATH: fakePath({ ...INSTALLERS, npm: 'echo "npm ERR! lockfile is out of date" >&2; exit 1' }) };
  const r = installPlugin({ db: w.db, home: w.home, cfg: w.cfg }, "human:me", "demo-video", { env });
  assert.deepEqual(
    r.ran.map((x) => x.ok),
    [false],
  );
  assert.match(r.ran[0]?.output ?? "", /npm ERR! lockfile is out of date/);
});

test("settings: the person's alone; a sensitive one goes to the vault and reaches only the plugin's process", () => {
  install();
  const c = { db: w.db, home: w.home };
  assert.throws(() => setSetting(c, "agent:lead", "demo-video", "openai_api_key", "x"), /the person's/);
  assert.throws(() => setSetting(c, "human:me via lead", "demo-video", "openai_api_key", "x"), /the person's/);
  const p = findPlugin(w.home, "demo-video");
  assert.ok(p);
  const before = pluginEnv(c, p, { PATH: "/usr/bin" });
  assert.equal(before.OPENAI_API_KEY, undefined, "an unset setting leaves its variable unset, not the text of its placeholder");
  setSetting(c, "human:me", "demo-video", "openai_api_key", "sk-test-123");
  assert.equal(settingValues(c, "demo-video").openai_api_key, "sk-test-123");
  const env = pluginEnv(c, p, { PATH: "/usr/bin" });
  assert.equal(env.OPENAI_API_KEY, "sk-test-123");
  assert.equal(env.CLAUDE_PLUGIN_OPTION_OPENAI_API_KEY, "sk-test-123");
  assert.equal(env.DEMO_VIDEO_CACHE, join(w.home.root, "plugins-data", "demo-video"));
  assert.match(
    String(env.PATH),
    new RegExp(`^${join(p.root, "bin")}:.*\\.venv/bin:.*node_modules/\\.bin:${join(w.home.root, "bin")}:/usr/bin:`),
  );
  const servers = pluginServers({ db: w.db, cfg: w.cfg, home: w.home }, "demo-video:narrator");
  assert.deepEqual(Object.keys(servers), ["plugin_demo-video_tts"]);
  assert.doesNotMatch(JSON.stringify(servers), /sk-test-123/, "the key isn't in what a harness is given");
  assert.deepEqual(pluginServers({ db: w.db, cfg: w.cfg, home: w.home }, "coder"), {}, "a role that doesn't use the plugin gets none");
});

test("radar plugin run: which command, what it's given, and what's missing first", () => {
  install();
  const p = findPlugin(w.home, "demo-video");
  assert.ok(p);
  const env = { PATH: "/usr/bin:/bin" };
  assert.deepEqual(resolveCommand(w.home, p, "demo-video", env), [join(p.root, "bin", "demo-video")]);
  assert.deepEqual(
    resolveCommand(w.home, p, "record", env),
    [join(p.root, "bin", "demo-video"), "record"],
    "its main command's subcommand",
  );
  assert.equal(resolveCommand(w.home, p, "../../etc/passwd", env), null, "nothing outside the plugin");

  const radar = (args: string[], path: string, extra: Record<string, string> = {}) => {
    try {
      return {
        code: 0,
        out: execFileSync(process.execPath, [join(import.meta.dirname, "../src/cli/main.ts"), ...args], {
          env: { ...process.env, RADAR_HOME: w.home.root, PATH: path, ...extra },
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        }),
      };
    } catch (e) {
      const x = e as { status: number; stdout: string; stderr: string };
      return { code: x.status, out: `${x.stdout}${x.stderr}` };
    }
  };
  const { ffmpeg: _, ...noFfmpeg } = INSTALLERS;
  const missing = radar(
    ["plugin", "run", "demo-video", "record", "--url", "http://localhost:3000"],
    fakePath({ ...noFfmpeg, claude: "exit 0" }),
  );
  assert.equal(missing.code, 1);
  assert.match(missing.out, /^demo-video can't run here yet:$/m);
  assert.match(missing.out, /^ {2}\+ ffmpeg isn't on PATH$/m);
  assert.match(
    missing.out,
    /^ {2}you: radar plugin install demo-video --programs {3}\(runs brew install ffmpeg, for the whole machine, then installs the rest into its data folder\)$/m,
  );

  const ran = radar(
    ["plugin", "run", "--anyway", "demo-video", "record", "--url", "http://localhost:3000"],
    fakePath({ ...INSTALLERS, claude: "exit 0" }),
  );
  assert.equal(ran.code, 0, ran.out);
  assert.match(ran.out, /^demo-video record --url http:\/\/localhost:3000$/m, "the script's flags reach it as typed");
  assert.match(ran.out, new RegExp(`^data=${join(w.home.root, "plugins-data", "demo-video")}$`, "m"));
  assert.match(ran.out, /^key=none$/m);

  const worker = radar(["plugin", "run", "--anyway", "demo-video", "record"], fakePath(INSTALLERS), {
    RADAR_ROLE: "coder",
    RADAR_TICKET: "rd-1",
    RADAR_EPOCH: "1",
  });
  assert.equal(worker.code, 2);
  assert.match(worker.out, /the coder role doesn't use the demo-video plugin/);
});

test("bin/ commands reach every agent's PATH as shims to radar plugin run, after its own programs", () => {
  install();
  const dir = syncBin(w.home.root);
  assert.ok(dir);
  assert.match(readFileSync(join(dir, "demo-video"), "utf8"), /plugin run 'demo-video' 'demo-video' "\$@"/);
  writeFileSync(join(dir, "mine"), "#!/bin/sh\necho mine\n");
  cpSync(join(pluginsDir(w.home), "demo-video"), join(w.dir, "away"), { recursive: true });
  rmSync(join(pluginsDir(w.home), "demo-video"), { recursive: true });
  syncBin(w.home.root);
  assert.ok(!existsSync(join(dir, "demo-video")), "a removed plugin's shim goes");
  assert.ok(existsSync(join(dir, "mine")), "a file Radar didn't write stays");
});

test("two plugins with the same command: the first has the shim, and the other's check says so and how to avoid it", () => {
  for (const name of ["alpha", "beta"]) {
    const root = join(pluginsDir(w.home), name);
    mkdirSync(join(root, ".claude-plugin"), { recursive: true });
    writeFileSync(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ name }));
    mkdirSync(join(root, "bin"), { recursive: true });
    writeFileSync(join(root, "bin", "build"), "#!/bin/sh\necho built\n", { mode: 0o755 });
  }
  assert.equal(binOwners(w.home.root).get("build"), "alpha");
  const c = { db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off"), actor: "human:me" } as unknown as Ctx;
  assert.doesNotMatch(checkText(c, "alpha"), /is also/);
  assert.match(
    checkText(c, "beta"),
    /build is also alpha's, and agents' PATH has alpha's: radar plugin run beta build still runs this one/,
  );
});

test("Needs fixing names a plugin a role uses that isn't ready, with the first thing to do", () => {
  install();
  setRole(w.db, w.home, "human:me", "writer", { plugins: ["demo-video"] });
  const lines = setupProblems({ db: w.db, home: w.home, cfg: w.cfg });
  assert.equal(lines.length, 1);
  assert.match(lines[0] ?? "", /^The demo-video plugin \(used by writer\) is (installable|unavailable) here \(fix: /);
});

test("policy: adding plugins, their settings and programs for the machine are the person's; listing, checking, installing into the data folder and running are anyone's", () => {
  const may = (role: string, command: string) =>
    decide({ tool: "bash", name: "Bash", input: { command }, cwd: w.home.root }, loadRole(w.home, role), w.home).allow;
  for (const cmd of [
    "radar plugin add ./demo-video",
    "radar plugin update demo-video",
    "radar plugin remove demo-video",
    "radar plugin config demo-video openai_api_key",
    "radar plugin config demo-video quality=high",
    "radar plugin install demo-video --programs",
    "brew install ffmpeg",
    "sudo apt-get install -y ffmpeg",
    "npm install -g playwright",
  ])
    assert.equal(may("lead", cmd), false, cmd);
  for (const cmd of [
    "radar plugin list",
    "radar plugin check demo-video",
    "radar plugin config demo-video",
    "radar plugin install demo-video",
  ])
    assert.equal(may("lead", cmd), true, cmd);
  assert.equal(may("coder", "radar plugin run demo-video record --url http://localhost:3000"), true);
  assert.equal(may("coder", "npm install"), true, "a repo's own packages are still the worker's");
});
