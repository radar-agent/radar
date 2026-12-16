// Holds read from the agent exits (src/harness/holds.ts): what shows a connection works again (a run that started after
// it failed and got going, never one from before), and a limit that is one model's own holding only that model.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { resumeWorkers } from "../src/conductor/conductor.ts";
import { event } from "../src/data/db.ts";
import { isModelLimit, isUsageLimit } from "../src/harness/down.ts";
import { agentsFailing, heldNow, probeState, QUICK_CRASH_MS, routeHold } from "../src/harness/holds.ts";
import { parseRoute } from "../src/harness/routes.ts";
import { nowMs, setClock } from "../src/lib/time.ts";
import { claim, createTicket } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => {
  setClock(Date.parse("2026-12-15T10:00:00Z"));
  w = world();
});
afterEach(() => w.cleanup());

const advance = (ms: number) => setClock(nowMs() + ms);
const exit = (route: string, p: { code: number; ms: number; why?: string; quick?: boolean }) =>
  event(w.db, "agent:worker-x", "agent_exit", null, {
    usd: 0,
    quick: p.quick ?? false,
    ...p,
    account: route.split("/").slice(0, 2).join("/"),
    route,
  });
const CURSOR_OUT =
  "Increase limits for faster responses: You're out of usage. Switch to Auto or Composer 2.5, or ask your admin to increase your limit to continue.";

test("a run that began before a connection stopped and ends well after shows nothing: the hold and its probe stand", () => {
  const LIMIT = "You've hit your 5-hour limit · resets 10:40am (UTC)";
  exit("claude/subscription/opus", { code: 1, ms: 1_500, why: LIMIT, quick: true });
  advance(60_000);
  exit("claude/subscription/opus@medium", { code: 0, ms: 17 * 60_000 });
  assert.equal(agentsFailing(w.db, nowMs(), "claude/subscription")?.kind, "limit", "still held until the reset");
  advance(40 * 60_000);
  assert.equal(agentsFailing(w.db, nowMs(), "claude/subscription"), null, "the reset ends it");
  const scope = { account: "claude/subscription" };
  assert.equal(probeState(w.db, nowMs(), scope), "first", "one worker goes first");
  const t = createTicket(w.db, "human:me", { title: "x" });
  claim(w.db, "conductor", t.id, "w", 60_000, nowMs(), { account: "claude/subscription", route: "claude/subscription/opus" });
  assert.equal(probeState(w.db, nowMs(), scope), "waiting", "counted from its claim, before its agent has launched");
  advance(QUICK_CRASH_MS + 1_000);
  assert.equal(probeState(w.db, nowMs(), scope), null, "it got going");
});

test("a run that started after the stop and ended well shows the connection works", () => {
  exit("pi/openrouter/x/y", { code: 1, ms: 1_000, quick: true });
  advance(5 * 60_000);
  exit("pi/openrouter/x/y", { code: 0, ms: 2 * 60_000 });
  assert.equal(probeState(w.db, nowMs(), { account: "pi/openrouter" }), null);
});

test("a limit that is one model's own holds that model on its connection; the connection's other models still run", () => {
  assert.ok(isModelLimit(CURSOR_OUT), "Cursor's words say to switch models");
  assert.ok(isModelLimit("You've reached the usage limit for this model. Switch to another model to keep going."));
  assert.ok(isUsageLimit("You've hit your 5-hour limit") && !isModelLimit("You've hit your 5-hour limit"), "Claude's is the whole plan's");
  exit("grok/cursor/grok-4.7@high", { code: 1, ms: 4_700, why: CURSOR_OUT, quick: true });
  const held = routeHold(w.db, nowMs(), parseRoute("grok/cursor/grok-4.7@medium"));
  assert.deepEqual([held?.account, held?.model, held?.kind], ["grok/cursor", "grok-4.7", "limit"], "any effort of that model");
  assert.equal(routeHold(w.db, nowMs(), parseRoute("grok/cursor/composer-2.5@medium")), null, "another model on the plan runs");
  assert.equal(agentsFailing(w.db, nowMs(), "grok/cursor"), null, "the connection isn't held");
  assert.deepEqual(
    heldNow(w.db, nowMs()).map((h) => [h.account, h.model]),
    [["grok/cursor", "grok-4.7"]],
  );
  // The other model running well says nothing about the exhausted one.
  advance(60_000);
  exit("grok/cursor/composer-2.5@medium", { code: 0, ms: 30_000 });
  assert.ok(routeHold(w.db, nowMs(), parseRoute("grok/cursor/grok-4.7")), "still held");
  // A lost login is the connection's, whichever model met it.
  exit("grok/cursor/composer-2.5", { code: 1, ms: 900, why: "Not signed in. Run: grok login", quick: true });
  assert.equal(routeHold(w.db, nowMs(), parseRoute("grok/cursor/composer-2.5"))?.model, undefined, "the whole connection");
});

test("radar resume on a model ends only that model's hold; on the connection, every hold on it", () => {
  exit("grok/cursor/grok-4.7", { code: 1, ms: 4_700, why: CURSOR_OUT, quick: true });
  exit("grok/cursor/grok-4.6", { code: 1, ms: 4_700, why: CURSOR_OUT, quick: true });
  assert.equal(resumeWorkers(w.db, "human:me", "grok/cursor", "grok-4.7"), CURSOR_OUT);
  assert.equal(routeHold(w.db, nowMs(), parseRoute("grok/cursor/grok-4.7")), null);
  assert.ok(routeHold(w.db, nowMs(), parseRoute("grok/cursor/grok-4.6")), "the other model's own hold stays");
  assert.equal(resumeWorkers(w.db, "human:me", "grok/cursor"), CURSOR_OUT, "says what it ended");
  assert.equal(routeHold(w.db, nowMs(), parseRoute("grok/cursor/grok-4.6")), null);
});
