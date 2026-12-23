import assert from "node:assert/strict";
import { storyOf } from "../../src/tasks/story.ts";
import { createStream } from "../../src/tasks/streams.ts";
import { createTicket, type Ticket } from "../../src/tasks/tickets.ts";
import type { Incident } from "../sim.ts";

const MIN = 60_000;

// A plan pass files work that can ship: a new item names no Radar id (its brief becomes the tracker issue and the PR,
// which never carry one), takes the stream's repo when it names none, and isn't work an open ticket, an open PR or
// something done lately already covers, unless the planner says how it differs.
export default {
  id: "plan-pass-files-what-ships",
  incident:
    "2026-12-19 to 21: plan passes filed 104 tickets in five days. 25 named Radar's ids in their briefs (\"the coverage report of rd-…\"), so their issues couldn't be filed and 15 PRs waited for the lead to file one by hand; one had no repo, so its worker asked and the lead refiled it; and some refiled work an open PR or a decision hours earlier already covered.",
  start: { start: "2026-12-21T09:00:00Z", poolSize: 4, maxWorkers: 3, autonomy: 3 },
  async run(sim) {
    createStream(sim.db, "human:sim", 3, "ui", {
      title: "The UI",
      match: { repos: ["clone"] },
      reserve: 1,
      checkouts: { clone: 1 },
      goal: "Invoices customers can export",
      milestone: "Exporting an invoice as CSV",
    });
    // An open PR someone opened by hand, and a ticket done this morning.
    sim.pr(48, { title: "Invoices: export an invoice as CSV" });
    await sim.sync();
    const report = createTicket(sim.db, "human:sim", { title: "Coverage report for the invoices module", repo: "clone", stream: "ui" });

    const tickFor = async (span: number) => {
      const end = sim.now() + span;
      while (sim.now() < end) {
        await sim.tick();
        sim.advance(MIN);
      }
    };
    // The coverage report runs and is done; then ui runs dry and gets a plan pass.
    await tickFor(2 * MIN);
    sim.handBack(report.id, { handoff: "Report in docs/coverage.md", outcome: "already-done" });
    await tickFor(15 * MIN);
    const pass = sim.db.prepare("SELECT id FROM tickets WHERE stage = 'stream-plan'").get() as { id: string } | undefined;
    assert.ok(pass, "ui starved: a plan pass");
    const json = (batch: unknown[]) => `\`\`\`json\n${JSON.stringify({ why: "the milestone", batch })}\n\`\`\``;

    // The planner's first batch, as plan passes wrote them.
    const first = sim.handBack(pass.id, {
      handoff: json([
        { title: "Raise coverage of the totals logic", brief: `Cover the gaps in ${report.id}'s coverage report.` },
        { title: "Export an invoice as CSV", brief: "Add a CSV download to the invoice page." },
      ]),
    });
    assert.equal(first.done, "refused", "the batch goes back to the planner while its run can fix it");
    const why = "why" in first ? String(first.why) : "";
    assert.match(why, new RegExp(`item 1: ${report.id} is a Radar id, which never go into the tracker issue`));
    assert.match(why, /item 2: it reads like acme\/app#48 \(open PR\): Invoices: export an invoice as CSV/);
    assert.doesNotMatch(why, /say which repo/, "one repo: the stream's");

    // Fixed: the report named by its file, and the CSV export left to the open PR.
    const second = sim.handBack(pass.id, {
      handoff: json([
        {
          title: "Raise coverage of the totals logic",
          brief: "Cover the gaps docs/coverage.md lists for the totals logic.",
          story: "Tests for the invoice totals.\n\n## Why\nA wrong total reaches the customer's invoice.",
        },
      ]),
    });
    assert.equal(second.done, "finished");
    const { id } = sim.db.prepare("SELECT id FROM tickets WHERE title = 'Raise coverage of the totals logic'").get() as { id: string };
    const filed: Ticket = sim.get(id);
    assert.equal(filed.repo, "clone", "it takes the stream's repo");
    assert.equal(filed.status, "todo");
    assert.deepEqual(
      storyOf(sim.db, id),
      { summary: "Tests for the invoice totals.", why: "A wrong total reaches the customer's invoice." },
      "a new item is filed with its story",
    );
  },
} satisfies Incident;
