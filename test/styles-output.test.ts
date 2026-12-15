// The style what Radar makes wears (outputStyle): a style's guide and kit beside its tokens, every agent told to use
// them, and plugins' scripts handed their paths.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { compile } from "../src/context/compile.ts";
import { APP_DEFAULTS } from "../src/lib/home.ts";
import { dataDir, pluginsDir, readPlugin, setBuiltInDir } from "../src/plugins/plugins.ts";
import { pluginEnv } from "../src/plugins/run.ts";
import { approveScopes } from "../src/plugins/scopes.ts";
import { styleFiles, styleSection } from "../src/styles/styles.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => {
  w = world();
  setBuiltInDir(join(w.dir, "no-built-in-plugins"));
  const styles = join(w.home.root, "styles");
  mkdirSync(join(styles, "acme", "kit"), { recursive: true });
  cpSync(join(APP_DEFAULTS, "styles", "radar.tokens.json"), join(styles, "acme.tokens.json"));
  writeFileSync(join(styles, "acme", "guide.md"), "# Acme\nOne accent per chart.\n");
  writeFileSync(join(styles, "acme", "kit", "tokens.css"), ":root{--accent:#0a7a45}\n");
  writeFileSync(join(styles, "acme", "kit", "toggle.js"), "// light and dark\n");
});
afterEach(() => {
  setBuiltInDir(null);
  w.cleanup();
});

test("a style's guide and kit are found beside its tokens; one with tokens alone has neither", () => {
  const f = styleFiles(w.home, "acme");
  assert.match(f.guide ?? "", /acme\/guide\.md$/);
  assert.deepEqual(
    f.kit.map((k) => k.split("/").pop()),
    ["toggle.js", "tokens.css"],
  );
  const radar = styleFiles(w.home, "radar");
  assert.equal(radar.guide, null);
  assert.deepEqual(radar.kit, []);
  assert.throws(() => styleFiles(w.home, "nope"), /no style nope/);
});

test("every agent is told the style what it makes wears: its CSS, its guide, its kit", () => {
  const plain = compile(w, { role: "coder", task: "x", dryRun: true }).system;
  assert.match(plain, /## How what people read looks\n.*made in the radar style.*radar style css radar/);
  assert.doesNotMatch(plain, /guide/);

  const c = compile({ ...w, cfg: { ...w.cfg, outputStyle: "acme" } }, { role: "writer", task: "x", dryRun: true }).system;
  assert.match(c, /made in the acme style/);
  assert.match(c, /Read its guide before you design anything: .*acme\/guide\.md/);
  assert.match(c, /Paste its kit into a page as it is, never retyped: kit\/toggle\.js, kit\/tokens\.css/);
  assert.equal(styleSection(w.home, "gone"), "", "a style that isn't there says nothing");
});

test("a plugin's script gets the style's CSS, guide and kit as RADAR_STYLE_*", () => {
  writeFileSync(join(w.home.root, "config.json"), JSON.stringify({ outputStyle: "acme" }));
  const root = join(pluginsDir(w.home), "report");
  mkdirSync(join(root, "skills", "report"), { recursive: true });
  writeFileSync(join(root, "skills", "report", "SKILL.md"), "---\nname: report\ndescription: Reports.\n---\nGo.\n");
  const p = readPlugin(w.home, root);
  assert.ok(p);
  const env = pluginEnv(w, p, { PATH: "/usr/bin" });
  assert.equal(env.RADAR_STYLE, "acme");
  assert.ok(env.RADAR_STYLE_CSS && existsSync(env.RADAR_STYLE_CSS));
  assert.match(readFileSync(env.RADAR_STYLE_CSS, "utf8"), /--color-/);
  assert.match(env.RADAR_STYLE_GUIDE ?? "", /acme\/guide\.md$/);
  assert.match(env.RADAR_STYLE_KIT ?? "", /acme\/kit$/);
});

test("a plugin's command is told the services the person approved for it, and reaches the Radar that ran it", () => {
  const root = join(pluginsDir(w.home), "health");
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(root, ".claude-plugin", "plugin.json"),
    JSON.stringify({
      name: "health",
      metadata: { radar: { services: { intercom: "read" }, skills: { post: { services: { slack: "write", intercom: "read" } } } } },
    }),
  );
  mkdirSync(join(root, "skills", "post"), { recursive: true });
  writeFileSync(join(root, "skills", "post", "SKILL.md"), "---\nname: post\ndescription: Posts.\n---\nGo.\n");
  const p = readPlugin(w.home, root);
  assert.ok(p);
  assert.equal(pluginEnv(w, p, { PATH: "/usr/bin" }).RADAR_PLUGIN_SERVICES, "", "nothing until the person approves");
  approveScopes(w, "human:me", p);
  const env = pluginEnv(w, p, { PATH: "/usr/bin" });
  assert.equal(env.RADAR_PLUGIN, "health");
  assert.equal(env.RADAR_PLUGIN_SERVICES, "intercom:read,slack:write");
  assert.equal(env.RADAR_HOME, w.home.root, "its radar commands reach the Radar that ran it");
  const dirs = String(env.PATH).split(":");
  assert.ok(dirs.indexOf(join(w.home.root, "bin")) < dirs.indexOf("/usr/bin"), "this Radar's shim before any other radar");
  assert.ok(existsSync(join(w.home.root, "bin", "radar")));
});

test("a plugin's ES module imports a package from its data folder, as require would", () => {
  const root = join(pluginsDir(w.home), "esm");
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  writeFileSync(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "esm" }));
  mkdirSync(join(root, "bin"), { recursive: true });
  writeFileSync(
    join(root, "bin", "go.mjs"),
    'import { hello } from "greet";\nimport { join } from "node:path";\nconsole.log(hello(join("a", "b")));\n',
  );
  const pkg = join(dataDir(w.home, "esm"), "node_modules", "greet");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "greet", type: "module", exports: "./index.js" }));
  writeFileSync(join(pkg, "index.js"), "export const hello = (s) => 'hello ' + s;\n");
  const p = readPlugin(w.home, root);
  assert.ok(p);
  const env = pluginEnv(w, p, { PATH: process.env.PATH });
  assert.equal(execFileSync(process.execPath, [join(root, "bin", "go.mjs")], { env, encoding: "utf8" }).trim(), "hello a/b");
  assert.throws(
    () =>
      execFileSync(process.execPath, ["-e", 'import("nothing-here").catch((e) => { console.error(e.code); process.exit(3) })'], {
        env,
        stdio: "pipe",
      }),
    /status 3|Command failed/,
  );
});
