import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { leftBy, parsePs, runOf, stopProcesses, sweepRunProcesses } from "../src/lib/run-processes.ts";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A process left running by a shell that has exited (as an agent's backgrounded dev server is), with a run's env. */
function orphan(ticket: string, epoch: number): number {
  // Node, as the leftovers usually are: macOS shows no environment for its own system binaries (sleep).
  const out = execFileSync("sh", ["-c", `"$0" -e "setTimeout(() => {}, 60000)" >/dev/null 2>&1 & echo $!`, process.execPath], {
    encoding: "utf8",
    env: { ...process.env, RADAR_TICKET: ticket, RADAR_EPOCH: String(epoch) },
  });
  return Number(out.trim());
}

test("a process's run is read from its environment, on macOS after its command line", () => {
  assert.deepEqual(runOf("PATH=/bin\0RADAR_TICKET=rd-abc123\0RADAR_EPOCH=4\0"), { ticket: "rd-abc123", epoch: 4 });
  assert.equal(runOf("RADAR_TICKET=rd-abc123"), null, "both, or it isn't a run's");
  const ps = [
    "  101     1 node preview.mjs dist 4173 PATH=/bin RADAR_TICKET=rd-abc123 RADAR_EPOCH=1 HOME=/h",
    "  102   101 node tsx watch src/ RADAR_EPOCH=2 RADAR_TICKET=rd-def456",
    "  103     1 /usr/bin/ssh-agent -l",
  ].join("\n");
  assert.deepEqual(parsePs(ps), [
    { pid: 101, ppid: 1, ticket: "rd-abc123", epoch: 1, command: "node preview.mjs dist 4173" },
    { pid: 102, ppid: 101, ticket: "rd-def456", epoch: 2, command: "node tsx watch src/" },
  ]);
});

test("what a run left running is found by its ticket and run, and stopped; another run's is left alone", async () => {
  const mine = orphan("rd-tst001", 3);
  const next = orphan("rd-tst001", 4);
  try {
    const left = leftBy("rd-tst001", 3);
    assert.deepEqual(
      left.map((p) => p.pid),
      [mine],
    );
    const stopped = await stopProcesses(left);
    assert.deepEqual(
      stopped.map((p) => p.pid),
      [mine],
    );
    assert.equal(alive(mine), false);
    assert.equal(alive(next), true, "the ticket's next run is still working");
  } finally {
    for (const p of [mine, next])
      try {
        process.kill(p, "SIGKILL");
      } catch {}
  }
});

test("the sweep stops what ended runs left, and only those, never itself", async () => {
  const ended = orphan("rd-tst002", 1);
  const running = orphan("rd-tst003", 1);
  const before = { ...process.env };
  // This process carries a run's environment too, as a worker does: it's never stopped.
  process.env.RADAR_TICKET = "rd-tst002";
  process.env.RADAR_EPOCH = "1";
  try {
    const gone = await sweepRunProcesses((ticket) => ticket === "rd-tst002");
    assert.ok(gone.some((p) => p.pid === ended));
    assert.ok(!gone.some((p) => p.pid === process.pid || p.ticket === "rd-tst003"));
    assert.equal(alive(ended), false);
    assert.equal(alive(running), true);
  } finally {
    process.env.RADAR_TICKET = before.RADAR_TICKET;
    process.env.RADAR_EPOCH = before.RADAR_EPOCH;
    if (before.RADAR_TICKET === undefined) delete process.env.RADAR_TICKET;
    if (before.RADAR_EPOCH === undefined) delete process.env.RADAR_EPOCH;
    for (const p of [ended, running])
      try {
        process.kill(p, "SIGKILL");
      } catch {}
  }
});
