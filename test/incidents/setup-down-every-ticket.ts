import assert from "node:assert/strict";
import { answerAsk, listAsks } from "../../src/inbox/asks.ts";
import { unhealthy } from "../../src/machines/health.ts";
import type { Incident } from "../sim.ts";

const DOWN =
  "failed to connect to the docker API at unix:///home/sim/.docker/run/docker.sock; check if the path is correct and if the daemon is running: dial unix /home/sim/.docker/run/docker.sock: connect: no such file or directory";

// A checkout step failing the same way for ticket after ticket on the only machine is the machine's, not each
// branch's: the repo's work there pauses after a few, the person is asked once, and tries back off until it's fixed.
export default {
  id: "setup-down-every-ticket",
  incident:
    "2026-12-11 08:38 local: after a reboot Docker wasn't running. On the only machine every ticket's up step failed at once, each ticket waited on its own, and the conductor went through the queue: 45 runs failed in 13 minutes, each leaving a tab, and nobody was asked to start Docker.",
  start: { start: "2026-12-11T16:38:00Z", poolSize: 4, maxWorkers: 4 },
  async run(sim) {
    for (let i = 1; i <= 20; i++) sim.ticket(`Ticket ${i}`);

    const failAll = async (span: string) => {
      let n = 0;
      const end = sim.now() + Number(span.replace("m", "")) * 60_000;
      while (sim.now() < end) {
        for (const id of await sim.tick()) {
          n++;
          sim.setupFails(id, "up", DOWN);
        }
        sim.advance("15s");
      }
      return n;
    };

    const first = await failAll("13m");
    assert.ok(first <= 5, `a few tickets show it's the machine, then the repo waits there (${first} failed in 13 minutes)`);
    assert.ok(unhealthy(sim.db, "local", "clone"), "the only machine is ruled out for the repo for a while");
    const asked = listAsks(sim.db, { status: "open", for: "person" }).filter((a) => /local/.test(a.question));
    assert.equal(asked.length, 1, "the person is asked once, with the step's output");
    assert.match(asked[0]?.why ?? "", /docker API/);

    // Still down an hour on: one ticket tries each time the wait ends, and the waits grow.
    const later = await failAll("60m");
    assert.ok(later <= 3, `tries back off while it's still down (${later} in the next hour)`);
    assert.equal(listAsks(sim.db, { status: "open", for: "person" }).filter((a) => /local/.test(a.question)).length, 1, "still one ask");

    // The person starts Docker and says so: work starts at once, and no ticket spent an attempt.
    answerAsk(sim.db, "human:sim via ui", asked[0]?.id as string, { choice: 0 });
    assert.equal(unhealthy(sim.db, "local", "clone"), null);
    const back = await sim.nextStart("1m");
    assert.ok(back.length >= 1, "the answer starts work again");
    const spent = sim.db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE attempts > 0").get() as { n: number };
    assert.equal(spent.n, 0, "a machine that can't ready checkouts costs no ticket an attempt");
    assert.deepEqual(sim.violations(), []);
  },
} satisfies Incident;
