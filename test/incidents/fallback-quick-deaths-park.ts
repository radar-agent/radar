import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

const LIMIT = "You've hit your 5-hour limit · resets 11pm (America/Los_Angeles)";
// Words no harness or provider pattern knows: only the run's shape (dead in seconds, nothing spent) says it's the agent.
const UNKNOWN = "request failed: upstream returned an unexpected response";
const CURSOR_OUT =
  "Increase limits for faster responses: You're out of usage. Switch to Auto or Composer 2.5, or ask your admin to increase your limit to continue.";
const CLAUDE = "claude/subscription/opus";
const GROK = "grok/cursor/grok-4.7";

export default {
  id: "fallback-quick-deaths-park",
  incident:
    "2026-12-05: Claude's limit moved a ticket to Grok Build on a Cursor plan that was out of usage too. Cursor's words weren't known, so each 4s, $0 death on it cost the ticket an attempt, and the probe after the crash hold parked it.",
  start: {
    start: "2026-12-05T18:00:00Z",
    maxWorkers: 1,
    routes: { "*": [CLAUDE, GROK] },
    catalog: { models: { [GROK]: { enabled: true } } },
  },
  async run(sim) {
    const id = sim.ticket("Tidy the settings page").id;
    const routeOf = () =>
      (sim.db.prepare("SELECT route FROM workers WHERE ticket = ? ORDER BY epoch DESC LIMIT 1").get(id) as { route: string }).route;

    assert.deepEqual(await sim.nextStart(), [id]);
    assert.equal(routeOf(), CLAUDE);
    sim.end(id, { exit: 1, why: LIMIT, ms: 120_000 });
    assert.equal(sim.get(id).attempts, 0, "Claude's limit costs nothing");

    // Grok on the Cursor plan dies in seconds, having spent nothing, in words nobody knows.
    assert.deepEqual(await sim.nextStart(), [id]);
    assert.ok(routeOf().startsWith(GROK), "Claude held: the next route takes it");
    sim.end(id, { exit: 1, why: UNKNOWN, ms: 4_000 });
    assert.equal(sim.get(id).attempts, 1, "a lone quick death costs one attempt");

    // The same death again on the same connection: the connection is failing, not the ticket.
    assert.deepEqual(await sim.nextStart("5m"), [id]);
    sim.end(id, { exit: 1, why: UNKNOWN, ms: 4_000 });
    assert.equal(sim.get(id).attempts, 1, "a second quick death in a row on the connection costs the ticket nothing");
    assert.deepEqual(await sim.nextStart("5m"), [id]);
    sim.end(id, { exit: 1, why: UNKNOWN, ms: 4_000 });
    assert.equal(sim.get(id).attempts, 1);
    assert.deepEqual(await sim.run("5m"), [], "three quick deaths hold the connection");

    // After the hold, the probe dies the same way: still the connection's failure, and the ticket is never parked.
    assert.deepEqual(await sim.nextStart("15m"), [id]);
    sim.end(id, { exit: 1, why: UNKNOWN, ms: 4_000 });
    assert.equal(sim.get(id).status, "todo", "quick deaths alone never park a ticket");
    assert.equal(sim.get(id).attempts, 1);

    // Cursor's own words for being out of usage are a usage limit: no attempt, and a limit hold on its connection.
    assert.deepEqual(await sim.nextStart("15m"), [id]);
    sim.end(id, { exit: 1, why: CURSOR_OUT, ms: 4_000 });
    assert.equal(sim.get(id).attempts, 1, "out of usage is the agent down");
    assert.equal(sim.get(id).status, "todo");
    assert.deepEqual(await sim.run("20m"), [], "both connections held at their limits: the work waits");
  },
} satisfies Incident;
