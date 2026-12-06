import assert from "node:assert/strict";
import { situation } from "../../src/context/situation.ts";
import { type LeadItem, leadEvents } from "../../src/lead/wake.ts";
import { consoleLogger } from "../../src/lib/log.ts";
import { perform } from "../../src/resources/registry.ts";
import { holdStream, resumeStream } from "../../src/tasks/autonomy.ts";
import { createStream } from "../../src/tasks/streams.ts";
import { createTicket } from "../../src/tasks/tickets.ts";
import type { Incident, Sim } from "../sim.ts";

const MIN = 60_000;
const PERSON = "human:sim";
const LEAD = "agent:lead";

// The person says only two streams' work runs for now. The lead holds General (everything no stream matches): its
// queued work waits, the lead can't queue more there, nothing nags it to plan General's next batch, and its briefing
// says General is held. General with work running isn't starved either.
export default {
  id: "general-held",
  incident:
    "2026-12-05: the person said to queue only three streams' work; the lead had no way to hold General, so it filed a gate ticket, kept queuing General work, and heard every half hour to plan General's next batch",
  start: { start: "2026-12-05T09:00:00Z", poolSize: 4, maxWorkers: 3 },
  async run(sim) {
    createStream(sim.db, PERSON, 3, "ui", { title: "UI", match: { titles: ["^UI"] } });
    createStream(sim.db, PERSON, 3, "billing", { title: "Billing", match: { titles: ["^Billing"] } });
    const ctx = (actor: string) => ({ db: sim.db, home: sim.w.home, cfg: sim.c.cfg, log: consoleLogger("t", "off"), actor });

    let cursor = (sim.db.prepare("SELECT COALESCE(MAX(seq), 0) AS s FROM events").get() as { s: number }).s;
    const heard: LeadItem[] = [];
    const tickFor = async (span: number) => {
      const end = sim.now() + span;
      while (sim.now() < end) {
        await sim.tick();
        const { items, last } = leadEvents(sim.db, cursor);
        cursor = last;
        heard.push(...items);
        sim.advance(MIN);
      }
    };
    const generalStarved = () => heard.filter((i) => /^General: nothing ready/.test(i.text));

    // A long General task runs on one of three workers: General has work going, so it isn't starved.
    const long = sim.ticket("Migrate the settings store").id;
    await tickFor(1 * MIN);
    assert.deepEqual(sim.running(), [long]);
    await tickFor(40 * MIN);
    assert.deepEqual(generalStarved(), [], "General with a ticket running isn't starved, though two workers are idle");
    sim.end(long, { done: true });

    // The person: only ui and billing work for now. The lead holds General.
    const waiting = createTicket(sim.db, LEAD, {
      title: "Tidy the logging setup",
      repo: "clone",
      status: "backlog",
      backlogWhy: "later",
    }).id;
    const queued = createTicket(sim.db, LEAD, { title: "Speed up the CSV export", repo: "clone" }).id;
    holdStream(ctx(LEAD), LEAD, "general", { why: "the person: only ui and billing work for now" });
    const uiWork = createTicket(sim.db, LEAD, { title: "UI: settings page", repo: "clone" }).id;
    await tickFor(2 * MIN);
    assert.deepEqual(sim.running(), [uiWork], "ui's work starts; General's queued ticket waits");

    // The lead can't queue General work while it's held, and is told what lifts the hold.
    assert.throws(
      () => perform(ctx(LEAD), "ticket", "patch", { id: waiting, input: { status: "todo" } }),
      /General is held.*only ui and billing.*radar stream resume general/s,
    );
    assert.throws(
      () => perform(ctx(LEAD), "ticket", "create", { input: { title: "Rotate the API keys", repo: "clone" } }),
      /General is held/,
    );
    // The briefing says so.
    const brief = situation({ db: sim.db, home: sim.w.home, cfg: sim.c.cfg });
    assert.match(brief, /General \(everything else\) \[HELD since [^\]]*only ui and billing/, "the briefing shows General's hold");
    assert.match(brief, /0 ready now, 1 waiting on a hold/, "General's queued ticket isn't next to start");

    // Hours with idle workers: General is held on purpose, so nothing asks the lead to plan its next batch.
    await tickFor(3 * 60 * MIN);
    assert.deepEqual(generalStarved(), [], "a held General isn't news");

    // The person lifts the hold: General's queued ticket starts.
    resumeStream(ctx(PERSON), PERSON, "general");
    await tickFor(2 * MIN);
    assert.ok(sim.running().includes(queued), "resumed: General's ticket starts");
  },
} satisfies Incident & { run(sim: Sim): Promise<void> };
