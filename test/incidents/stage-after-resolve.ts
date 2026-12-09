import assert from "node:assert/strict";
import { getPr, type PrRow, prStage, prStatus, resolveThread } from "../../src/prs/prs.ts";
import type { Incident } from "../sim.ts";

const thread = (isResolved: boolean) => ({
  id: "T_9",
  path: "src/app.ts",
  line: 4,
  isResolved,
  isOutdated: false,
  comments: [
    {
      id: "C_9",
      author: "lint-bot[bot]",
      body: "Unused import.",
      url: "https://github.com/acme/app/pull/190#c9",
      at: "2026-12-09T00:00:00Z",
    },
  ],
});

export default {
  id: "stage-after-resolve",
  incident:
    "2026-12-09: after the lead resolved the last threads on approved PRs, every read was cheap (GitHub's updatedAt " +
    "doesn't move when a thread is resolved), so the PRs stayed in feedback and `pr list --stage ready` left out four " +
    "that could merge.",
  start: { start: "2026-12-09T00:00:00Z" },
  async run(sim) {
    const key = "acme/app#190";
    const at = "2026-12-09T00:00:00Z";
    sim.pr(190, { reviewDecision: "APPROVED", threads: [thread(false)], updatedAt: at });
    sim.sync();
    const stage = () => prStage(prStatus(getPr(sim.db, key) as PrRow)?.snap as NonNullable<ReturnType<typeof prStatus>>["snap"]);
    assert.equal(stage(), "feedback");

    resolveThread({ db: sim.db, cfg: sim.prc.cfg, gh: sim.gh }, "agent:lead", getPr(sim.db, key) as PrRow, "T_9");
    sim.pr(190, { reviewDecision: "APPROVED", threads: [thread(true)], updatedAt: at });
    sim.advance("1m");
    const r = sim.sync();
    assert.equal(r.detailed, 1, "Radar's own write makes the next read a full one");
    assert.equal(stage(), "ready", "the stage shows the resolved thread");
  },
} satisfies Incident;
