// Where plugins, skills and roles came from: the built-in plugins that ship with Radar (defaults/plugins/), yours that
// replace one, and the tags every list shows (built-in, yours, added, made by Radar).
import assert from "node:assert/strict";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { skillOrigins, writeSkill } from "../src/context/skills.ts";
import { listPlugins, originsFile, pluginsDir, setBuiltInDir } from "../src/plugins/plugins.ts";
import { addStaged, removePlugin, SourceError, stage, stageUpdate } from "../src/plugins/sources.ts";
import { createRole, listRoleInfo, originTag, withMakers } from "../src/roles/edit.ts";
import { type World, world } from "./helpers.ts";

const FIXTURE = join(import.meta.dirname, "fixtures", "plugins", "demo-video");
let w: World;
let builtIns: string;
beforeEach(() => {
  w = world();
  builtIns = join(w.dir, "built-in-plugins");
  mkdirSync(builtIns, { recursive: true });
  setBuiltInDir(builtIns);
});
afterEach(() => {
  setBuiltInDir(null);
  w.cleanup();
});

/** A plugin of one skill and one role, in `dir`. */
function plugin(dir: string, name: string, description = `The ${name} plugin`) {
  const root = join(dir, name);
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  writeFileSync(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ name, description }));
  mkdirSync(join(root, "skills", "make"), { recursive: true });
  writeFileSync(join(root, "skills", "make", "SKILL.md"), `---\nname: make\ndescription: ${description}: making things.\n---\nSteps.\n`);
  mkdirSync(join(root, "agents"), { recursive: true });
  writeFileSync(join(root, "agents", "maker.md"), `---\nname: maker\ndescription: Makes things.\n---\nYou make things.\n`);
  return root;
}

test("a built-in plugin is listed as built-in, with its skills and roles; yours of its name replaces it", () => {
  plugin(builtIns, "toolkit");
  const [p] = listPlugins(w.home);
  assert.equal(p?.origin, "built-in");
  assert.equal(skillOrigins(w.db, w.home).find((s) => s.name === "toolkit:make")?.origin, "built-in");
  const role = listRoleInfo(w.home).find((r) => r.name === "toolkit:maker");
  assert.ok(role);
  assert.equal(originTag(role), "from a built-in plugin");

  plugin(pluginsDir(w.home), "toolkit", "My toolkit");
  const all = listPlugins(w.home);
  assert.equal(all.length, 1);
  assert.equal(all[0]?.origin, "added");
  assert.equal(all[0]?.overrides, true);
  assert.equal(all[0]?.description, "My toolkit");
  assert.match(skillOrigins(w.db, w.home).find((s) => s.name === "toolkit:make")?.description ?? "", /^My toolkit/);
});

test("a built-in plugin isn't updated or removed by hand; adding one of its name replaces it", () => {
  plugin(builtIns, "demo-video");
  assert.throws(
    () => removePlugin(w, "human:me", "demo-video"),
    (e: Error) => e instanceof SourceError && /is built in/.test(e.message),
  );
  assert.throws(() => stageUpdate(w, "demo-video"), /is built in: it updates with Radar/);
  const added = addStaged(w, "human:me", stage(w.home, FIXTURE));
  assert.equal(added.origin, "added");
  assert.equal(listPlugins(w.home).find((p) => p.name === "demo-video")?.overrides, true);
  removePlugin(w, "human:me", "demo-video");
  assert.equal(listPlugins(w.home).find((p) => p.name === "demo-video")?.origin, "built-in", "taking yours out puts the built-in back");
});

test("a plugin Radar made is tagged so, from the record beside the plugins, not from anything in its own files", () => {
  cpSync(FIXTURE, join(pluginsDir(w.home), "demo-video"), { recursive: true });
  assert.equal(listPlugins(w.home)[0]?.origin, "added", "a folder put in by hand is added");
  writeFileSync(originsFile(w.home), JSON.stringify({ "demo-video": "made by Radar" }));
  assert.equal(listPlugins(w.home)[0]?.origin, "made by Radar");
  assert.equal(skillOrigins(w.db, w.home).find((s) => s.name === "demo-video:demo-video")?.origin, "made by Radar");
});

test("skills and roles say who made them: built-in, yours, or made by Radar", () => {
  writeSkill(w.db, w.home, "human:me", "my-notes", { description: "Mine.", body: "x" }, { create: true });
  writeSkill(w.db, w.home, "agent:lead", "uptime-chart", { description: "Radar's.", body: "x" }, { create: true });
  writeSkill(w.db, w.home, "human:me via lead", "recap", { description: "Radar's, with the person there.", body: "x" }, { create: true });
  const by = new Map(skillOrigins(w.db, w.home).map((s) => [s.name, s.origin]));
  assert.equal(by.get("my-notes"), "yours");
  assert.equal(by.get("uptime-chart"), "made by Radar");
  assert.equal(by.get("recap"), "made by Radar");
  assert.equal(by.get("research"), "built-in");

  createRole(w.db, w.home, "agent:lead", "charter", { description: "Makes charts.", prompt: "You make charts." });
  createRole(w.db, w.home, "human:me", "scribe", { description: "Takes notes.", prompt: "You take notes." });
  const roles = new Map(withMakers(w.db, listRoleInfo(w.home)).map((r) => [r.name, originTag(r)]));
  assert.equal(roles.get("charter"), "made by Radar");
  assert.equal(roles.get("scribe"), "yours");
  assert.equal(roles.get("coder"), "built-in");
});

test("Radar's own built-in plugins read without a problem and are ready anywhere", () => {
  setBuiltInDir(null);
  const maker = listPlugins(w.home).find((p) => p.name === "plugin-maker");
  assert.ok(maker);
  assert.equal(maker.origin, "built-in");
  assert.deepEqual(maker.problems, []);
  assert.deepEqual(
    maker.skills.map((s) => s.name),
    ["plugin-maker:make", "plugin-maker:package"],
  );
});
