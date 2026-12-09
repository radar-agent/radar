// An agent in a checkout gets the checkout's own variables, even those the environment allowlist doesn't pass.
import assert from "node:assert/strict";
import { test } from "node:test";
import { agentRunEnv } from "../src/conductor/worker.ts";
import type { Slot } from "../src/pool/pool.ts";

const slot: Slot = {
  repo: "my-app",
  idx: 2,
  path: "/tmp/pool/my-app/slot-2",
  state: "leased",
  ticket: "rd-test01",
  leased_at: 0,
  deps_print: null,
  broken_why: null,
  last_used_at: null,
  stream: null,
  holder_pid: null,
  num: 2,
};

// A worker process's own environment, as the conductor starts it: it holds the checkout's variables too.
const from = { PATH: "/usr/bin", COMPOSE_PROJECT_NAME: "radar-my-app-s2", RADAR_PORT_BASE: "20040" };

test("an agent in a checkout gets its compose project and port block", () => {
  const env = agentRunEnv("custom", slot, "rd-test01", {}, { from: { PATH: "/usr/bin" } });
  assert.equal(env.COMPOSE_PROJECT_NAME, "radar-my-app-s2");
  assert.equal(env.RADAR_PORT_BASE, "20040");
  assert.equal(env.RADAR_TICKET, "rd-test01");
});

test("an agent outside a checkout gets no compose project, whatever the worker's environment holds", () => {
  const env = agentRunEnv("custom", null, "rd-test01", {}, { from });
  assert.equal(env.COMPOSE_PROJECT_NAME, undefined);
});
