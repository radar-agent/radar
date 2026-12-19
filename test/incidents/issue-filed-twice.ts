import assert from "node:assert/strict";
import { parse } from "../../src/cli/args.ts";
import newCommand from "../../src/cli/commands/new.ts";
import type { Ctx } from "../../src/cli/context.ts";
import { listTickets, setStatus, type Ticket } from "../../src/tasks/tickets.ts";
import { addTracker } from "../../src/trackers/index.ts";
import { createIssue, linkIssue, linksOf, setRepoTracker } from "../../src/trackers/issues.ts";
import { syncTrackers } from "../../src/trackers/sync.ts";
import { FakeTracker } from "../fake-tracker.ts";
import type { Incident } from "../sim.ts";

export default {
  id: "issue-filed-twice",
  incident:
    "The lead filed a ticket with `radar new` in a repo that requires Linear issues, and while its filing waited on Linear, the " +
    "conductor's filer saw a ticket with no issue and filed a second one. It happened to 15 tickets in two days; two more were " +
    "given a new issue beside one the lead had just linked.",
  start: { start: "2026-12-17T05:37:00Z" },
  async run(sim) {
    const fake = new FakeTracker();
    const untrack = addTracker(fake);
    try {
      const lead = "agent:lead";
      const ctx: Ctx = { db: sim.db, home: sim.wc.home, cfg: sim.c.cfg, log: sim.c.log, actor: lead };
      const conductor = () => syncTrackers({ db: sim.db, home: sim.wc.home, log: sim.c.log });
      setRepoTracker(sim.db, lead, "clone", { tracker: "fake", team: "ENG", required: true });
      await conductor(); // its first pass starts from now

      // The lead's `radar new` files the ticket, then its issue; Linear is slow to answer.
      const release = fake.hold();
      const before = new Set(listTickets(sim.db).map((t) => t.id));
      const filing = (newCommand as { run: (c: Ctx, a: ReturnType<typeof parse>) => Promise<number> }).run(
        ctx,
        parse(["Browser tests for the order history page", "--repo", "clone", "--brief", "Cover the page's filters."]),
      );
      for (let i = 0; i < 20 && listTickets(sim.db).length === before.size; i++) await new Promise((r) => setImmediate(r));
      const t = listTickets(sim.db).find((x) => !before.has(x.id)) as Ticket;
      assert.ok(t, "the ticket is filed before its issue");

      // The conductor passes while the lead's filing waits on Linear: the ticket is minutes old, so it's left to its filer.
      await conductor();
      sim.advance("20s");
      await conductor();
      assert.equal(fake.created.length, 0, "the conductor files nothing for new work");
      release();
      await filing;
      sim.advance("6m");
      await conductor();
      assert.equal(fake.created.length, 1, "one issue for the ticket");
      assert.deepEqual(
        linksOf(sim.db, t.id).map((l) => l.key),
        ["ENG-200"],
      );

      // Older work queued while the lead files its issue: the lead's filing holds the ticket, so the conductor waits.
      const older = sim.ticket("Equipment detail page criteria", { status: "backlog" });
      sim.advance("1h");
      const release2 = fake.hold();
      const filing2 = createIssue(ctx, older.id);
      setStatus(sim.db, lead, older.id, "todo");
      await conductor();
      assert.equal(fake.created.length, 1, "the conductor files nothing while the lead's filing holds the ticket");
      assert.equal(sim.count("issue_create_failed"), 0, "and doesn't try, so the lead hears of no failure");
      release2();
      await filing2;
      await conductor();
      assert.equal(fake.created.length, 2);
      assert.equal(linksOf(sim.db, older.id).length, 1);

      // A ticket whose title names its issue gets that one, not a new one.
      const named = sim.ticket("ENG-45: Archived projects appear in the search results");
      fake.add("ENG-45", { title: "Archived projects appear in the search results" });
      sim.advance("6m");
      await conductor();
      assert.deepEqual(
        linksOf(sim.db, named.id).map((l) => l.key),
        ["ENG-45"],
      );
      assert.equal(fake.created.length, 2, "nothing filed for it");

      // A ticket linked to an issue isn't given a second one by a later `radar issue create`.
      fake.add("ENG-88");
      const linked = sim.ticket("Retire the old export job");
      await linkIssue(ctx, linked.id, "ENG-88");
      await assert.rejects(createIssue(ctx, linked.id), /already has ENG-88/);
      assert.equal(fake.created.length, 2);
    } finally {
      untrack();
    }
  },
} satisfies Incident;
