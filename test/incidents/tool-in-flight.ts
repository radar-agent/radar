import assert from "node:assert/strict";
import { runWorker } from "../../src/conductor/worker-api.ts";
import { handleHook } from "../../src/hook/hook.ts";
import { slotOfTicket } from "../../src/pool/pool.ts";
import type { Incident, Sim } from "../sim.ts";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The silence watchdog (silent-agent) stopped an agent that printed nothing and made no tool call for 20 minutes. But
// an agent waiting on its own tool call is silent too: a test suite that takes 25 minutes, with no output until it
// ends, would have been stopped at 20 as hung, its ticket failed, and the next attempt stopped the same way. A call in
// flight (its pre-tool hook seen, its post-tool not yet) gets workerToolMinutes (90) instead, and the stop names it.
export default {
  id: "tool-in-flight",
  incident:
    "2026-12-04 10:00: a worker running a long, silent test suite would be stopped as hung at workerIdleMinutes, though the suite was still running.",
  start: { start: "2026-12-04T10:00:00Z", maxWorkers: 1 },
  async run(sim: Sim) {
    const t = sim.ticket("Rebuild the search index in one pass");
    assert.deepEqual(await sim.tick(), [t.id]);
    const epoch = sim.get(t.id).claim_epoch;
    const slot = slotOfTicket(sim.db, t.id);
    assert.ok(slot);
    // The agent's tool calls, through Radar's own hook, as Claude Code sends them.
    const hook = (ev: "pre-tool" | "post-tool", command: string) =>
      handleHook(
        { home: sim.wc.home, db: sim.db, log: sim.wc.log, env: { RADAR_ROLE: "coder", RADAR_TICKET: t.id, RADAR_EPOCH: String(epoch) } },
        ev,
        "claude",
        JSON.stringify({
          hook_event_name: ev === "pre-tool" ? "PreToolUse" : "PostToolUse",
          tool_name: "Bash",
          tool_input: { command },
          cwd: slot.path,
        }),
      );

    const c = { ...sim.wc, cfg: { ...sim.c.cfg, heartbeatMs: 50 } };
    process.env.RADAR_WORKER_COMMAND = JSON.stringify(["sh", "-c", "sleep 30"]);
    let ended: number | null = null;
    try {
      const run = runWorker(c, t.id, epoch).then((code) => {
        ended = code;
        return code;
      });
      for (let i = 0; i < 100 && !sim.db.prepare("SELECT 1 FROM run_context WHERE ticket = ? AND epoch = ?").get(t.id, epoch); i++)
        await wait(50);
      await wait(300);

      // 1. A test suite in flight for 40 minutes with nothing printed: the idle clock doesn't run, so it isn't stopped.
      assert.doesNotMatch(hook("pre-tool", "pnpm test"), /deny|block/);
      sim.advance("40m");
      await wait(600); // a dozen watchdog checks
      assert.equal(ended, null, "a call in flight isn't silence");
      assert.equal(sim.count("worker_idle"), 0);
      // It comes back; the agent starts a build at once.
      hook("post-tool", "pnpm test");
      hook("pre-tool", "pnpm build");

      // 2. The build hangs past workerToolMinutes (90): stopped, the reason naming the call.
      sim.advance("91m");
      const code = await Promise.race([run, wait(8_000).then(() => "still running" as const)]);
      assert.notEqual(code, "still running", "a call past its cap is stopped");
    } finally {
      delete process.env.RADAR_WORKER_COMMAND;
    }
    const after = sim.get(t.id);
    assert.equal(after.status, "todo");
    assert.match(after.last_error ?? "", /tool call `pnpm build` was still running after 91 minutes/);
    assert.equal(after.attempts, 1, "a failed attempt");
    const idle = sim.db.prepare("SELECT payload FROM events WHERE kind = 'worker_idle' AND ticket = ?").all(t.id) as { payload: string }[];
    assert.equal(idle.length, 1);
    assert.equal(JSON.parse(idle[0]?.payload ?? "{}").tool, "pnpm build");
  },
} satisfies Incident;
