// Claude Code refuses its Edit and Write tools under .claude/ whatever Radar allows (a worker's one-line
// skill fix was refused twice, then filed): an agent that changes files on it is told, with the way around it.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { startInfo } from "../src/conductor/worker-api.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { claim, createTicket } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => {
  delete process.env.RADAR_ROUTE;
  w.cleanup();
});

function systemFor(role: string, route: string): string {
  const t = createTicket(w.db, "human:me", { title: "Fix the skill's stale line", role });
  const { epoch } = claim(w.db, "conductor", t.id, `worker-${t.id}`, w.cfg.leaseMs);
  process.env.RADAR_ROUTE = route;
  return startInfo({ db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off") }, t.id, epoch, {
    cwd: w.dir,
    inSlot: false,
    draftPath: "/d",
  }).system;
}

test("a worker on Claude Code is told how to change files under .claude/", () => {
  assert.match(
    systemFor("coder", "claude/subscription/sonnet"),
    /## Claude Code\nClaude Code refuses its Edit and Write tools under `\.claude\/`[\s\S]*shell command/,
  );
});

test("not on another harness, and not for a role that only reads", () => {
  assert.doesNotMatch(systemFor("coder", "pi/openrouter/some-model"), /refuses its Edit and Write/);
  assert.doesNotMatch(systemFor("stepback", "claude/subscription/sonnet"), /refuses its Edit and Write/);
});
