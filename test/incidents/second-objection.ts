import assert from "node:assert/strict";
import { g } from "../helpers.ts";
import type { Incident } from "../sim.ts";

const asks = (id: string, body: string, commit: string) => ({
  id,
  author: "sam",
  state: "CHANGES_REQUESTED",
  body,
  at: "2026-12-22T09:00:00Z",
  commit,
  trusted: true,
});

// Each review that requests changes is a finding of its own. A reviewer who asks for something else hasn't found the
// round's fix wanting, so it gets a round; what stops a PR whose reviewer keeps asking is the budget of rounds.
export default {
  id: "second-objection",
  incident:
    "2026-12-22: a reviewer's first request was fixed; they then asked for something else, and the PR stepped back as if " +
    "the first had come back, though one round had settled everything asked of it.",
  start: { start: "2026-12-22T09:00:00Z" },
  async run(sim) {
    const bodies = [
      "Name the timeout; 30 is a magic number.",
      "Now that it has a name, document it in the settings page.",
      "The settings page should say what happens when it's 0.",
      "And link that section from the changelog.",
    ];
    /** Sam's next review, on the head the last round pushed. */
    const review = (n: number) => {
      sim.pr(420, {
        headSha: `head${n}`,
        changedFiles: 2,
        reviewDecision: "CHANGES_REQUESTED",
        reviews: bodies.slice(0, n + 1).map((b, i) => asks(`R${i}`, b, `head${i}`)),
        updatedAt: `2026-12-22T1${n}:00:00Z`,
      });
      sim.sync();
    };
    g(sim.w.clone, "branch", "radar/rd-420");
    review(0);
    const t = sim.prTicket(420) as string;
    for (let n = 0; n < 3; n++) {
      if (n) review(n);
      assert.equal(sim.stepBacks().length, 0, `objection ${n + 1} is a new one, not the last coming back`);
      assert.ok(sim.queued(t), `objection ${n + 1} gets a round`);
      assert.ok(sim.get(t).brief.includes(bodies[n] as string));
      assert.deepEqual(await sim.nextStart(), [t]);
      sim.end(t, { done: true });
      sim.advance("10m");
    }

    // Three rounds and still not approved: the budget steps it back, however new the fourth request is.
    review(3);
    assert.ok(!sim.queued(t), "no fourth round");
    const [back, ...more] = sim.stepBacks();
    assert.equal(more.length, 0);
    assert.match(back?.brief ?? "", /isn't converging: 3 rounds without converging/);
  },
} satisfies Incident;
