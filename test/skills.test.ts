// Skills loaded on demand are counted, on every harness: `radar skill <name>` records the load, and `radar skill stats`
// sets each skill's loads against how often the roles that list it started, so a skill nobody loads shows up.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { loadSkill, SkillError, skillStats } from "../src/context/skills.ts";
import { recordContext, usageTags } from "../src/usage/ledger.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

const lead = { actor: "human:me via lead", role: "lead", ticket: null };
const start = (role: string, ticket: string | null, at: number) =>
  recordContext(
    w.db,
    ticket,
    ticket ? 1 : null,
    [{ name: "skills", tokens: 300 }],
    usageTags(w.db, ticket, ticket ? 1 : null, { role }),
    at,
  );

test("loading a skill gives its instructions and counts the load against the roles that started", () => {
  const s = loadSkill(w.db, w.home, "research", lead);
  assert.match(s.body, /Every claim gets a source/);
  loadSkill(w.db, w.home, "research", lead);
  assert.throws(
    () => loadSkill(w.db, w.home, "nope", lead),
    (e) => e instanceof SkillError && /Skills: .*research/.test(e.message),
  );

  for (let i = 0; i < 4; i++) start("lead", null, 1000 + i);
  const stats = skillStats(w.db, w.home, 0, { lead: ["research", "handoff"], researcher: ["research"] });
  const research = stats.find((x) => x.skill === "research");
  assert.equal(research?.loads, 2);
  assert.deepEqual(
    research?.roles.find((r) => r.role === "lead"),
    { role: "lead", loads: 2, starts: 4 },
    "2 loads in 4 starts",
  );
  assert.deepEqual(
    research?.roles.find((r) => r.role === "researcher"),
    { role: "researcher", loads: 0, starts: 0 },
  );
  const handoff = stats.find((x) => x.skill === "handoff");
  assert.equal(handoff?.loads, 0, "a skill the lead has but never loaded is listed, with none");
  assert.equal(stats[0]?.skill, "research", "the most loaded first");
});

test("radar skill prints the skill and records who loaded it; radar skill stats reads it back", () => {
  const radar = (args: string[], env: Record<string, string> = {}) =>
    execFileSync(process.execPath, [join(import.meta.dirname, "../src/cli/main.ts"), ...args], {
      env: { ...process.env, RADAR_HOME: w.home.root, ...env },
      encoding: "utf8",
    });
  assert.match(radar(["skill", "handoff"], { RADAR_ROLE: "coder", RADAR_TICKET: "rd-1", RADAR_EPOCH: "1" }), /^# Skill: handoff\n/);
  assert.match(radar(["skill", "list"]), /^handoff\s+built-in\s+How to hand work back/m);
  const stats = JSON.parse(radar(["skill", "stats", "--json"])) as {
    skill: string;
    loads: number;
    roles: { role: string; loads: number }[];
  }[];
  assert.equal(stats.find((s) => s.skill === "handoff")?.roles.find((r) => r.role === "coder")?.loads, 1);
});
