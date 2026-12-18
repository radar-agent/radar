// What agents are told about what they can use: the lead's map stays short and points at skills that exist, modules'
// skills reach the lead and go with their module, every command a skill names exists, `radar find` answers in the
// words people use, and a run is pointed at the skills that fit its task without being handed all of them.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { after, afterEach, beforeEach, test } from "node:test";
import { MODULE_COMMANDS, resolve } from "../src/cli/command.ts";
import { findables } from "../src/cli/commands/find.ts";
import { commands } from "../src/cli/commands/index.ts";
import { MODULES } from "../src/cli/modules.ts";
import { GLANCE, OPERATING } from "../src/context/briefing.ts";
import { compile, operatingSection, skillHints, skillsIndex, tokens } from "../src/context/compile.ts";
import { rank } from "../src/context/find.ts";
import { listSkills } from "../src/context/skills.ts";
import { loadModules } from "../src/lib/modules.ts";
import { loadRole } from "../src/roles/roles.ts";
import { createTicket } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => {
  w = world();
});
afterEach(() => {
  w.cleanup();
  loadModules(MODULES);
});
after(() => loadModules(MODULES));

test("the lead's map is short: a line per area naming its skill, the detail in the skills", () => {
  const manual = operatingSection(w.home);
  assert.ok(tokens(manual) <= 3000, `the lead's manual is ${tokens(manual)} tokens; move detail into the area's skill`);
  for (const line of GLANCE.list()) assert.ok(tokens(line) <= 75, `a module's map line is one short line: ${line.slice(0, 80)}…`);
  for (const p of OPERATING.list()) assert.ok(tokens(p) <= 110, `a module's standing instruction is short: ${p.slice(0, 80)}…`);

  const skills = new Set(listSkills(w.home).map((s) => s.name));
  const named = [...manual.matchAll(/^- \*[^*]+\* \(`([a-z0-9:-]+)`\)/gm)].map((m) => m[1] as string);
  assert.ok(named.length >= 10, "the map names a skill on most lines");
  for (const n of named) assert.ok(skills.has(n), `the map names skill ${n}, which doesn't exist`);

  // A module that adds commands says so on the map, or the lead won't know they're there.
  const said = new Set([...GLANCE.owned(), ...OPERATING.owned()].map((o) => o.module));
  for (const m of new Set(MODULE_COMMANDS.owned().map((o) => o.module)))
    assert.ok(said.has(m), `module ${m} adds commands but no line on the lead's map`);
});

test("every radar command the lead's manual and the built-in skills name exists", () => {
  const all = commands();
  const texts = [
    { from: "the lead's manual", text: operatingSection(w.home) },
    ...listSkills(w.home)
      .filter((s) => s.origin === "built-in")
      .map((s) => ({ from: `skill ${s.name}`, text: s.body })),
  ];
  for (const { from, text } of texts)
    for (const m of text.matchAll(/`radar ([a-z][^`]*)`/g)) {
      const words: string[] = [];
      for (const word of (m[1] as string).split(/\s+/)) {
        if (!/^[a-z][a-z-]*(\|[a-z-]+)*$/.test(word)) break;
        words.push(word.split("|")[0] as string);
      }
      assert.ok(resolve(all, words), `${from} names \`radar ${m[1]}\`, and no command is ${words.join(" ")}`);
    }
});

test("a module's skill reaches the lead without the lead naming it, and goes when the module does", () => {
  const lead = loadRole(w.home, "lead");
  assert.ok(!lead.skills.includes("flows"));
  assert.match(skillsIndex(w.home, lead), /- flows: /);
  assert.doesNotMatch(skillsIndex(w.home, loadRole(w.home, "coder")), /flows/, "a skill for the lead isn't a coder's");

  loadModules(MODULES.filter((m) => m.id !== "flows"));
  assert.doesNotMatch(skillsIndex(w.home, lead), /- flows: /);
  assert.ok(!listSkills(w.home).some((s) => s.name === "flows"));
  assert.doesNotMatch(operatingSection(w.home), /radar flow/);
});

test("radar find answers in the words people use, with what modules add", () => {
  const items = findables(w.home, commands());
  const top = (q: string, n = 3) => rank(q, items, { limit: n }).map((f) => f.name);
  assert.equal(top("what order should PRs merge in")[0], "pr order");
  assert.ok(top("file a ticket").includes("new"));
  assert.ok(top("stop a running worker").includes("status"));
  assert.ok(top("how many workers can run at once").includes("maxWorkers"), "a setting, by its camelCase key");
  assert.ok(top("wait for an event in a workflow").includes("core/wait"), "a workflow's node type");
  assert.ok(top("triage bug reports").includes("triage"), "a starter workflow");
  assert.deepEqual(top("zebra xylophone"), []);

  loadModules(MODULES.filter((m) => m.id !== "flows"));
  const without = findables(w.home, commands());
  assert.ok(!without.some((f) => f.kind === "node type" || f.name === "flow show"), "nothing of a module that isn't there");
});

test("radar find records what was looked for, so a search that finds nothing shows", () => {
  const radar = (...args: string[]) =>
    execFileSync(process.execPath, [join(import.meta.dirname, "../src/cli/main.ts"), ...args], {
      env: { ...process.env, RADAR_HOME: w.home.root, RADAR_ROLE: "coder" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  assert.match(radar("find", "tell a running worker something"), /radar tell/);
  assert.match(radar("find", "zebra xylophone"), /Nothing matches/);
  const rows = w.db.prepare("SELECT payload FROM events WHERE kind = 'capability_searched' ORDER BY seq").all() as { payload: string }[];
  const found = rows.map((r) => JSON.parse(r.payload) as { query: string; found: number; role: string });
  assert.deepEqual(
    found.map((f) => [f.query, f.found > 0, f.role]),
    [
      ["tell a running worker something", true, "coder"],
      ["zebra xylophone", false, "coder"],
    ],
  );
  assert.match(radar("skill", "stats"), /not found[\s\S]*"zebra xylophone"\s+1×\s+by coder/);
  assert.doesNotMatch(radar("skill", "stats"), /"tell a running worker something"/, "only what found nothing");
});

test("a run is pointed at the skills that fit its task, and only those", () => {
  const coder = loadRole(w.home, "coder");
  assert.match(skillHints(w.home, coder, "Write the release notes email for customers"), /- writing: /);
  assert.equal(skillHints(w.home, coder, "Fix the flaky login test"), "", "nothing fits, nothing said");
  assert.doesNotMatch(
    skillHints(w.home, coder, "Plan the review of the pull request queue"),
    /planning|pull-requests/,
    "the lead's skills are the lead's",
  );
  assert.equal(skillHints(w.home, loadRole(w.home, "writer"), "Write the release notes email"), "", "a skill it has already isn't hinted");

  const ticket = createTicket(w.db, "human:t", { title: "Draft a reply to the customer's support email" });
  const r = compile({ db: w.db, home: w.home, cfg: w.cfg }, { role: "coder", ticket });
  assert.match(r.prompt, /## Skills that may fit this task\n[\s\S]*- writing: /);
  assert.match(r.system, /radar find "<what you want to do>"/, "a role with a shell is told how to find a command");
  const session = compile({ db: w.db, home: w.home, cfg: w.cfg }, { role: "lead", task: "[radar] New session: make a plugin of it" });
  assert.doesNotMatch(session.prompt, /Skills that may fit/, "a session's opening words aren't a task to match");
});
