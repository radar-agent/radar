// Where plugins come from (src/plugins/sources.ts): a folder, a git repository pinned to its commit, and Claude Code
// and Codex marketplaces; update shows what changed before it's applied; remove trashes the plugin and its data. Git
// sources are repositories in a temp dir, reached by file:// URLs; nothing is fetched from the network.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { setSetting } from "../src/plugins/config.ts";
import * as sources from "../src/plugins/data/plugin-sources.ts";
import { dataDir, findPlugin, pluginsDir } from "../src/plugins/plugins.ts";
import {
  abandon,
  addStaged,
  applyUpdate,
  compare,
  parseSource,
  removePlugin,
  runsWhat,
  stage,
  stageUpdate,
  unchanged,
} from "../src/plugins/sources.ts";
import { decide } from "../src/policy/policy.ts";
import { loadRole } from "../src/roles/roles.ts";
import { g, type World, world } from "./helpers.ts";

const FIXTURE = join(import.meta.dirname, "fixtures", "plugins", "demo-video");
let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

const ME = "human:me";
const c = () => ({ db: w.db, home: w.home });

/** A git repository holding the fixture (at `sub`, or its root), with one commit; its file:// URL. */
function repo(name: string, sub = ""): { dir: string; url: string } {
  const dir = join(w.dir, name);
  mkdirSync(dir, { recursive: true });
  g(dir, "init", "-q", "-b", "main");
  cpSync(FIXTURE, join(dir, sub), { recursive: true });
  commit(dir, "first");
  return { dir, url: `file://${dir}` };
}
function commit(dir: string, msg: string) {
  g(dir, "add", "-A");
  g(dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", msg);
}

test("a source is a folder, a git URL with an optional #ref, or github:org/repo", () => {
  assert.deepEqual(parseSource("github:acme/plugins#v2"), {
    kind: "git",
    url: "https://github.com/acme/plugins.git",
    ref: "v2",
    subdir: null,
  });
  assert.deepEqual(parseSource("https://git.example.com/acme/p.git"), {
    kind: "git",
    url: "https://git.example.com/acme/p.git",
    ref: null,
    subdir: null,
  });
  assert.deepEqual(parseSource("git@git.example.com:acme/p.git#main"), {
    kind: "git",
    url: "git@git.example.com:acme/p.git",
    ref: "main",
    subdir: null,
  });
  assert.equal(parseSource(FIXTURE).kind, "folder");
  assert.throws(() => parseSource(join(w.dir, "nowhere")), /neither a folder nor a git URL/);
});

test("add from a folder copies it in and runs nothing; it says what the plugin would run", () => {
  const s = stage(w.home, FIXTURE);
  const p = addStaged(c(), ME, s);
  assert.equal(p.root, join(pluginsDir(w.home), "demo-video"));
  assert.ok(!existsSync(dataDir(w.home, "demo-video")), "no data folder: nothing ran");
  assert.deepEqual(readdirSync(join(pluginsDir(w.home), ".staging")), [], "staging is left empty");
  assert.equal(sources.get(w.db, "demo-video")?.kind, "folder");
  const runs = runsWhat(p);
  assert.ok(runs.includes("commands agents can run: bin/demo-video"));
  assert.ok(runs.some((r) => /^MCP server tts: .*bin\/demo-video tts-server$/.test(r)));
  assert.ok(runs.includes("setup, once: npx playwright install chromium"));
  assert.ok(runs.some((r) => r.startsWith("may install for the whole machine, with your OK: ffmpeg")));
  assert.ok(runs.includes("says it contacts: brand.example.com, speech.platform.bing.com, api.openai.com"));
  assert.throws(() => addStaged(c(), ME, stage(w.home, FIXTURE)), /already a plugin demo-video/);
});

test("adding, updating and removing are the person's, in code as in the policy", () => {
  const s = stage(w.home, FIXTURE);
  assert.throws(() => addStaged(c(), "agent:lead", s), /the person's/);
  assert.throws(() => addStaged(c(), "human:me via lead", s), /the person's/);
  addStaged(c(), ME, s);
  assert.throws(() => removePlugin(c(), "agent:lead", "demo-video"), /the person's/);
  const lead = loadRole(w.home, "lead");
  assert.equal(
    decide({ tool: "bash", name: "Bash", input: { command: "radar plugin add github:acme/plugins demo-video" }, cwd: w.dir }, lead, w.home)
      .allow,
    false,
  );
});

test("a git source is pinned to its commit, and update shows what changed before --yes puts it in place", () => {
  const r = repo("demo-repo");
  const first = g(r.dir, "rev-parse", "HEAD");
  addStaged(c(), ME, stage(w.home, r.url));
  assert.equal(sources.get(w.db, "demo-video")?.sha, first);

  const same = stageUpdate(c(), "demo-video");
  assert.ok(unchanged(compare(findPlugin(w.home, "demo-video") as never, same.plugin)));

  const manifest = join(r.dir, ".claude-plugin", "plugin.json");
  const json = JSON.parse(readFileSync(manifest, "utf8"));
  json.version = "1.3.0";
  json.metadata.radar.setup.push({ run: ["python3", "-m", "whisper", "--download"], done: "whisper" });
  writeFileSync(manifest, JSON.stringify(json, null, 2));
  writeFileSync(join(r.dir, "bin", "demo-video"), "#!/bin/sh\necho changed\n");
  writeFileSync(join(r.dir, "README.md"), "notes\n");
  commit(r.dir, "second");
  const second = g(r.dir, "rev-parse", "HEAD");

  const s = stageUpdate(c(), "demo-video");
  const ch = compare(findPlugin(w.home, "demo-video") as never, s.plugin);
  assert.deepEqual(ch.version, ["1.2.0", "1.3.0"]);
  assert.deepEqual(ch.manifest, ["metadata.radar.setup"]);
  assert.deepEqual(ch.runs, ["changed .claude-plugin/plugin.json", "changed bin/demo-video"]);
  assert.deepEqual(ch.other, ["added README.md"]);
  assert.match(readFileSync(join(pluginsDir(w.home), "demo-video", "bin", "demo-video"), "utf8"), /stand-in/, "nothing moved yet");

  mkdirSync(dataDir(w.home, "demo-video"), { recursive: true });
  writeFileSync(join(dataDir(w.home, "demo-video"), "kept"), "x");
  applyUpdate(c(), ME, s);
  assert.match(readFileSync(join(pluginsDir(w.home), "demo-video", "bin", "demo-video"), "utf8"), /changed/);
  assert.equal(sources.get(w.db, "demo-video")?.sha, second);
  assert.equal(sources.get(w.db, "demo-video")?.version, "1.3.0");
  assert.ok(existsSync(join(dataDir(w.home, "demo-video"), "kept")), "its data folder stays across an update");
  assert.ok(
    readdirSync(w.home.trash).some((n) => n.startsWith("plugin-demo-video-old-")),
    "the old copy is in the trash",
  );

  const back = stageUpdate(c(), "demo-video", first);
  assert.deepEqual(
    compare(findPlugin(w.home, "demo-video") as never, back.plugin).version,
    ["1.3.0", "1.2.0"],
    "--ref moves it to any commit",
  );
});

test("a Claude Code marketplace: its entries by relative path and by another repository", () => {
  const other = repo("demo-only");
  const m = join(w.dir, "market");
  mkdirSync(join(m, ".claude-plugin"), { recursive: true });
  cpSync(FIXTURE, join(m, "plugins", "demo-video"), { recursive: true });
  writeFileSync(
    join(m, ".claude-plugin", "marketplace.json"),
    JSON.stringify({
      name: "acme-tools",
      owner: { name: "Acme" },
      plugins: [
        { name: "demo-video", source: "./plugins/demo-video", description: "Demo videos" },
        { name: "remote-demo", source: { source: "url", url: other.url } },
        { name: "from-npm", source: { source: "npm", package: "@acme/x" } },
      ],
    }),
  );
  g(m, "init", "-q", "-b", "main");
  commit(m, "market");
  const url = `file://${m}`;

  assert.throws(() => stage(w.home, url), /is a marketplace: name the plugin to add .* It has: demo-video, remote-demo, from-npm/);
  assert.throws(() => stage(w.home, url, "nope"), /has no plugin nope/);
  assert.throws(() => stage(w.home, url, "from-npm"), /its source is npm, which Radar doesn't fetch/);
  assert.throws(
    () => stage(w.home, url, "remote-demo"),
    /the marketplace's remote-demo is the plugin demo-video|is the plugin demo-video, not remote-demo/,
  );

  const p = addStaged(c(), ME, stage(w.home, url, "demo-video"));
  const row = sources.get(w.db, p.name);
  assert.equal(row?.subdir, "plugins/demo-video");
  assert.equal(row?.via, url);
  assert.equal(row?.sha, g(m, "rev-parse", "HEAD"));
  const again = stageUpdate(c(), p.name);
  assert.ok(unchanged(compare(p, again.plugin)), "update reads the marketplace again");
  abandon(w.home, again);
  assert.deepEqual(readdirSync(join(pluginsDir(w.home), ".staging")), []);
});

test("a Codex marketplace (.agents/plugins/marketplace.json) with a local entry", () => {
  const m = join(w.dir, "codex-market");
  mkdirSync(join(m, ".agents", "plugins"), { recursive: true });
  cpSync(FIXTURE, join(m, "plugins", "demo-video"), { recursive: true });
  writeFileSync(
    join(m, ".agents", "plugins", "marketplace.json"),
    JSON.stringify({ name: "acme", plugins: [{ name: "demo-video", source: { source: "local", path: "./plugins/demo-video" } }] }),
  );
  assert.equal(addStaged(c(), ME, stage(w.home, m, "demo-video")).name, "demo-video");
});

test("remove: the plugin and its data folder go to the trash, its settings and secrets are forgotten", () => {
  addStaged(c(), ME, stage(w.home, FIXTURE));
  mkdirSync(dataDir(w.home, "demo-video"), { recursive: true });
  setSetting(c(), ME, "demo-video", "openai_api_key", "sk-test-123");
  const trashed = removePlugin(c(), ME, "demo-video");
  assert.equal(trashed.length, 2);
  assert.ok(trashed.every((t) => t.startsWith(w.home.trash)));
  assert.equal(findPlugin(w.home, "demo-video"), null);
  assert.ok(!existsSync(dataDir(w.home, "demo-video")));
  assert.equal(sources.get(w.db, "demo-video"), undefined);
  assert.throws(() => stageUpdate(c(), "demo-video"), /by hand|no plugin/);
});

test("a plugin put in by hand has nothing to update from", () => {
  cpSync(FIXTURE, join(pluginsDir(w.home), "demo-video"), { recursive: true });
  assert.throws(() => stageUpdate(c(), "demo-video"), /put in ~\/\.radar\/plugins\/ by hand/);
});
