import assert from "node:assert/strict";
import { adoptPr, getPr, setShepherd, submitReview } from "../../src/prs/prs.ts";
import { getTicket } from "../../src/tasks/tickets.ts";
import { snap } from "../fakes.ts";
import type { Incident } from "../sim.ts";

export default {
  id: "adopted-pr-review-asked",
  incident:
    "The lead adopted a teammate's PR, with shepherding off, to watch it; then the person's review was asked on it and " +
    "shepherding was switched on. The follower read it as a PR to review (from GitHub's review requests) while its row " +
    "said Radar works on it (adopted), so it filed a review ticket whose `radar pr review` was refused four times: " +
    '"isn\'t a PR you were asked to review".',
  start: { start: "2026-12-17T06:00:00Z" },
  async run(sim) {
    const key = "acme/app#31";
    const theirs = (o = {}) => snap(31, { author: "alex", headRef: "alex/export-numbers", ...o });
    sim.pr(1);
    sim.sync();
    const repo = getPr(sim.db, "acme/app#1")?.repo;
    assert.ok(repo);
    sim.gh.set(theirs());
    adoptPr(sim.db, "agent:lead", { owner: "acme", name: "app", number: 31 }, repo);
    setShepherd(sim.db, "agent:lead", false, { keys: [key] });
    sim.sync();

    // Later that day the person's review is asked on it, and the person switches shepherding on.
    sim.advance("17h");
    sim.gh.asked = [theirs({ updatedAt: "2026-12-17T23:50:00Z" })];
    setShepherd(sim.db, "human:sam", true, { keys: [key] });
    sim.sync();

    const row = getPr(sim.db, key);
    assert.equal(row?.kind, "ours", "adopted: Radar works on it, whatever GitHub's requests say");
    const t = row?.ticket ? getTicket(sim.db, row.ticket) : null;
    assert.notEqual(t?.stage, "pr-review", "no review of a PR Radar works on itself");

    const reviews = sim.db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE stage = 'pr-review'").get() as { n: number };
    assert.equal(reviews.n, 0, "nothing filed that the review command would refuse");
    // A review of it is refused with the way to get one: hand it back, and it's reviewed like any PR asking for you.
    assert.throws(
      () => submitReview(sim.prc as never, "agent:lead", getPr(sim.db, key) as never, { event: "COMMENT", body: "x", comments: [] }),
      /radar pr drop acme\/app#31/,
    );
  },
} satisfies Incident;
