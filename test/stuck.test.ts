import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { handleHook } from "../src/hook/hook.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { noteCall, recentSteps } from "../src/policy/stuck.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => {
  w = world();
});
afterEach(() => w.cleanup());

const bash = (command: string) => ({ tool: "bash" as const, name: "Bash", input: { command }, cwd: "/slot" });
const edit = (file_path: string) => ({
  tool: "edit" as const,
  name: "Edit",
  input: { file_path, old_string: "a", new_string: "b" },
  cwd: "/slot",
});

test("the same call four times with nothing changed is a loop; a re-run after an edit isn't", () => {
  for (let i = 0; i < 3; i++) assert.equal(noteCall(w.db, "rd-1", 1, bash("pnpm test"), false), null);
  noteCall(w.db, "rd-1", 1, edit("src/a.ts"), false);
  for (let i = 0; i < 3; i++) assert.equal(noteCall(w.db, "rd-1", 1, bash("pnpm  test"), false), null, "whitespace doesn't make it new");
  const s = noteCall(w.db, "rd-1", 1, bash("pnpm test"), false);
  assert.equal(s?.kind, "repeat");
  assert.equal(s?.action, "warn");
  assert.match(s?.message ?? "", /state your hypothesis/);
  // It resets after firing; the second time in the same run, Radar stops the run.
  for (let i = 0; i < 3; i++) noteCall(w.db, "rd-1", 1, bash("pnpm test"), false);
  assert.equal(noteCall(w.db, "rd-1", 1, bash("pnpm test"), false)?.action, "stop");
  assert.equal(noteCall(w.db, "rd-1", 2, bash("pnpm test"), false), null, "a new run starts clean");
  assert.ok(recentSteps(w.db, "rd-1", 1).every((x) => x === "pnpm test" || x.startsWith("Edit")));
});

test("a refused call retried is a loop; two calls ping-ponging are caught as repeats", () => {
  assert.equal(noteCall(w.db, "rd-2", 1, bash("cat ~/.npmrc"), true), null);
  assert.equal(noteCall(w.db, "rd-2", 1, bash("cat ~/.npmrc"), true)?.kind, "refused");
  for (let i = 0; i < 6; i++) assert.equal(noteCall(w.db, "rd-3", 1, bash(i % 2 ? "git status" : "git diff"), false), null);
  assert.equal(noteCall(w.db, "rd-3", 1, bash("git diff"), false)?.kind, "repeat", "the 4th git diff, at cycle 4");
});

test("the hook refuses the looping call with the message, for a worker's run only", () => {
  const ctx = {
    home: w.home,
    db: w.db,
    log: consoleLogger("t", "off"),
    env: { RADAR_ROLE: "coder", RADAR_TICKET: "rd-9", RADAR_EPOCH: "1" },
  };
  const call = JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" }, cwd: "/slot" });
  for (let i = 0; i < 3; i++) assert.equal(handleHook(ctx, "pre-tool", "claude", call), "");
  assert.match(handleHook(ctx, "pre-tool", "claude", call), /"permissionDecision":"deny".*nothing changed/);
  const lead = { ...ctx, env: { RADAR_ROLE: "lead" } };
  for (let i = 0; i < 6; i++) assert.equal(handleHook(lead, "pre-tool", "claude", call), "", "the lead in conversation isn't watched");
});
