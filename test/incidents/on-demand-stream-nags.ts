import assert from "node:assert/strict";
import { situation } from "../../src/context/situation.ts";
import { leadEvents } from "../../src/lead/wake.ts";
import { createStream } from "../../src/tasks/streams.ts";
import { snap } from "../fakes.ts";
import { g } from "../helpers.ts";
import type { Incident } from "../sim.ts";

// A stream that fills only when someone asks for a review has nothing to plan between requests: on demand, it's never
// starved and never asked to be planned, and a review request that comes in runs at once on its reserve.
export default {
  id: "on-demand-stream-nags",
  incident:
    "2026-12-15: the reviews stream fills only when someone requests a review; between requests the lead heard every 10 to 20 minutes that it had nothing ready and should plan its next batch or hold it, and holding it would have stopped the review requests themselves.",
  start: { start: "2026-12-15T09:00:00Z", poolSize: 4, maxWorkers: 3, autonomy: 2 },
  async run(sim) {
    createStream(sim.db, "human:sim", 3, "reviews", {
      title: "Reviews people ask for",
      match: { titles: ["^Review PR"] },
      reserve: 1,
      checkouts: { clone: 1 },
      on_demand: true,
    });
    const cursor = (sim.db.prepare("SELECT COALESCE(MAX(seq), 0) AS s FROM events").get() as { s: number }).s;
    const nags = () => leadEvents(sim.db, cursor).items.filter((i) => /stream reviews: nothing ready/.test(i.text));

    await sim.run("3h");
    assert.deepEqual(
      nags().map((i) => i.text),
      [],
      "the lead never hears that an on-demand stream has nothing ready",
    );
    assert.equal(
      (
        sim.db
          .prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'stream_starved' AND json_extract(payload, '$.stream') = 'reviews'")
          .get() as { n: number }
      ).n,
      0,
      "nor is it reported starved anywhere (its page, the inbox), nor given a plan pass",
    );
    const brief = situation({ db: sim.db, home: sim.w.home, cfg: sim.c.cfg, available: sim.c.available });
    assert.doesNotMatch(brief, /reviews \[[^\]]*STARVED/, "nor does its briefing");
    assert.match(brief, /- reviews: [^\n]*on demand/, "the briefing says it runs only what arrives");

    // Someone asks for a review of a branch they pushed: its ticket runs on the stream's reserve at once.
    g(sim.w.upstream, "branch", "sam/record-form");
    sim.gh.asked = [snap(412, { author: "sam", headRef: "sam/record-form", title: "Record form" })];
    sim.sync();
    const review = sim.prTicket(412) as string;
    assert.match(sim.get(review).title, /^Review PR #412/);
    assert.deepEqual(await sim.nextStart(), [review], "the review starts");
    sim.end(review, { done: true });
    await sim.run("2h");
    assert.deepEqual(nags(), [], "and when it's done, the stream waits quietly for the next request");
  },
} satisfies Incident;
