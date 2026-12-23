// What agents are told about what they can use: the lead's map stays short and points at skills that exist, modules'
// skills reach the lead and go with their module, every command a skill names exists, `radar find` answers in the
// words people use, and a run is pointed at the skills that fit its task without being handed all of them.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, beforeEach, test } from "node:test";
import { type Command, MODULE_COMMANDS, resolve } from "../src/cli/command.ts";
import { findables } from "../src/cli/commands/find.ts";
import { commands } from "../src/cli/commands/index.ts";
import { helpFor, sections } from "../src/cli/help.ts";
import { MODULES } from "../src/cli/modules.ts";
import { GLANCE, OPERATING } from "../src/context/briefing.ts";
import { compile, operatingSection, skillHints, skillsIndex, tokens } from "../src/context/compile.ts";
import { rank } from "../src/context/find.ts";
import { listSkills } from "../src/context/skills.ts";
import { STARTERS } from "../src/flows/starters.ts";
import { loadModules } from "../src/lib/modules.ts";
import { fieldsOf, RESOURCES } from "../src/resources/registry.ts";
import { listRoles, loadRole } from "../src/roles/roles.ts";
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

/** What every agent reads that names commands: the lead's manual, every skill (modules' too), every role, the prompts
 *  Radar starts sessions with, and the briefs of the starter workflows' agent nodes. */
function guidanceTexts(home: World["home"]): { from: string; text: string }[] {
  return [
    { from: "the lead's manual", text: operatingSection(home) },
    ...listSkills(home).map((s) => ({ from: `skill ${s.name}`, text: s.body })),
    ...listRoles(home).map((r) => ({ from: `role ${r}`, text: loadRole(home, r).body })),
    ...readdirSync(join(import.meta.dirname, "../defaults/prompts")).map((f) => ({
      from: `prompt ${f}`,
      text: readFileSync(join(import.meta.dirname, "../defaults/prompts", f), "utf8"),
    })),
  ];
}

/** The flags `radar <command>` takes, as far as its definition says: those it declares, else those its help shows
 *  (its own entries and the lines others give it, `radar new … --issue`); null when it takes any (`--<field>`). */
function flagsOf(all: readonly Command[], c: Command): Set<string> | null {
  if (c.flags) return new Set([...c.flags, "help", "profile"]);
  // A section's notes can give every command in it a flag ("in a PR ticket's worker (or with --pr)").
  const section = sections().find((s) => c.group === s.id || s.entries.some((e) => typeof e === "string" && e.split("#")[0] === c.name));
  const notes = (section?.entries ?? []).flatMap((e) => (typeof e === "string" ? [] : [e.note])).join("\n");
  const help = `${helpFor(all, c.name)}\n${notes}`;
  if (/--<field>|--<flag>/.test(help) && !["new"].includes(c.name)) return null;
  return new Set(["help", "profile", "json", ...[...help.matchAll(/--([A-Za-z][A-Za-z0-9_-]*)/g)].map((m) => m[1] as string)]);
}

/** Why `radar <line>` doesn't fit a command and its flags, or null. */
function misfit(all: readonly Command[], line: string): string | null {
  const words: string[] = [];
  for (const raw of line.trim().split(/\s+/)) {
    const word = raw.replace(/[,.:)\\]+$/, "");
    if (!/^[a-z][a-z0-9-]*(\|[a-z0-9-]+)*$/.test(word)) break;
    words.push(word.split("|")[0] as string);
    if (word !== raw) break;
  }
  const r = resolve(all, words);
  if (!r) return `no command is ${words.join(" ")}`;
  const given = [...line.matchAll(/(?:^|\s|\[)--([A-Za-z][A-Za-z0-9_-]*)/g)].map((m) => m[1] as string);
  if (["get", "create", "patch", "delete", "list"].includes(r.command.name)) {
    const res = RESOURCES.find((x) => x.name === r.pos[0] || x.plural === r.pos[0]);
    if (!res && r.command.name !== "list") return r.pos[0] && !r.pos[0].startsWith("<") ? `no resource ${r.pos[0]}` : null;
    if (!res) return null;
    const fields = new Set(Object.keys(fieldsOf(res)).flatMap((k) => [k, k.replace(/_/g, "-")]));
    const bad = given.filter((f) => !["json", "accept"].includes(f) && !fields.has(f.replace(/^append-/, "")));
    return bad.length ? `${res.name} has no field ${bad.map((f) => `--${f}`).join(", ")}` : null;
  }
  const takes = flagsOf(all, r.command);
  const bad = takes ? given.filter((f) => !takes.has(f)) : [];
  return bad.length ? `radar ${r.command.name} doesn't take ${bad.map((f) => `--${f}`).join(", ")}` : null;
}

test("every radar command an agent is told about exists, with the flags it's told to give", () => {
  const all = commands();
  const wrong: string[] = [];
  for (const { from, text } of guidanceTexts(w.home))
    for (const m of text.matchAll(/`radar ([a-z][^`]*)`/g)) {
      const why = misfit(all, m[1] as string);
      if (why) wrong.push(`${from}: \`radar ${m[1]}\`: ${why}`);
    }
  // A starter's agent brief names commands in prose: its words up to the first that isn't one.
  for (const s of STARTERS)
    for (const m of JSON.stringify(s.doc).matchAll(/\bradar ((?:[a-z][a-z-]* ?)+)/g)) {
      const words = (m[1] as string).trim().split(" ");
      if (!resolve(all, words.slice(0, 2)) && !resolve(all, words.slice(0, 1)))
        wrong.push(`starter ${s.id}: radar ${m[1]}: no such command`);
    }
  assert.deepEqual(wrong, []);
});

test("every radar command Radar's own messages name exists, with the flags they give", () => {
  // Briefings, news, refusals and hints are built in code: each `radar <command> …` in a string, where its first word
  // is a command (prose that only says "radar" is left alone), up to the end of its quote or clause.
  const all = commands();
  const top = new Set(all.flatMap((c) => [c.name, ...(c.aliases ?? [])].map((n) => n.split(" ")[0] as string)));
  const wrong: string[] = [];
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
      d.isDirectory() ? walk(join(dir, d.name)) : d.name.endsWith(".ts") ? [join(dir, d.name)] : [],
    );
  const src = join(import.meta.dirname, "../src");
  for (const file of walk(src))
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
        for (const m of line.matchAll(/(?<![\w/.-])radar ([a-z][^`"'\n]*)/g)) {
          // It ends at a quote, a bracket, a help column's gap, the next of several (` | `) or the end of a clause.
          const said = (m[1] as string).split(/[`"';()]|\s{2,}| \| |, (?=then|or|and|so|which|to)|\. /)[0] as string;
          // Prose that says "radar" is left alone: a command starts with one, or is written as one (`<id>`, `--flag`).
          if (said.includes("${") || !(top.has(said.split(" ")[0] as string) || /<[a-z-]+>|(^|\s)--[a-z]/.test(said))) continue;
          const why = misfit(all, said.replace(/[,.:]+(\s|$)/g, "$1"));
          if (why) wrong.push(`${file.slice(src.length + 1)}:${i + 1}: radar ${said}: ${why}`);
        }
      });
  assert.deepEqual(wrong, []);
});

test("a flag a command's help shows is one it takes", () => {
  const all = commands();
  const wrong: string[] = [];
  for (const c of all) {
    if (!c.flags || !c.help) continue;
    // Its own lines: a line that documents another command (`radar new … --issue`) is that one's.
    const own = [c.help]
      .flat()
      .join("\n")
      .split(/\n(?=\s*radar )/)
      .filter(
        (e) =>
          !/^\s*radar /.test(e) ||
          e.trim().startsWith(`radar ${c.name}`) ||
          (c.aliases ?? []).some((x) => e.trim().startsWith(`radar ${x}`)),
      );
    for (const e of own) {
      const bad = [...e.matchAll(/--([a-z][a-z0-9-]*)/g)].map((m) => m[1] as string).filter((f) => !c.flags?.includes(f) && f !== "help");
      // A flag after "(… radar <other> …" belongs to that other command.
      const others = bad.filter((f) => !new RegExp(`radar (?!${c.name})[a-z][^\\n]*--${f}`).test(e));
      if (others.length) wrong.push(`radar ${c.name}: its help shows ${others.map((f) => `--${f}`).join(", ")}, which it refuses`);
    }
  }
  assert.deepEqual(wrong, []);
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
