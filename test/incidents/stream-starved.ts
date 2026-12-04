import assert from "node:assert/strict";
import { type LeadItem, leadEvents } from "../../src/lead/wake.ts";
import { createStream } from "../../src/tasks/streams.ts";
import { createTicket, setStatus } from "../../src/tasks/tickets.ts";
import { g } from "../helpers.ts";
import type { Incident, Sim } from "../sim.ts";

const MIN = 60_000;

// 2026-12-03, as the lead and the person found it: three workers free all day, nine todo tickets in the catalog stream
// blocked by one ticket used as a gate and parked in backlog since 2026-11-30, the ui stream's planned chain parked in
// backlog by the lead, and a day of news that was all PR rounds. Nothing reported what wasn't happening. And the busy
// version the next day: PR rounds fill every worker, the ui stream's lent reserve among them, so "a free worker and
// nothing ready" never fires while ui still has nothing of its own going.
export default {
  id: "stream-starved",
  incident:
    "2026-12-03: three workers sat free while nine todo tickets waited on a gate parked in backlog for three days and the ui stream's chain sat parked in backlog; the lead's news was all PR rounds, and nothing said what wasn't happening.",
  start: { start: "2026-11-30T17:00:00Z", poolSize: 5, maxWorkers: 3 },
  async run(sim) {
    createStream(sim.db, "human:sim", 3, "ui", {
      title: "The UI waves",
      match: { titles: ["^UI"] },
      reserve: 1,
      lend: true,
      checkouts: { clone: 1 },
    });
    createStream(sim.db, "human:sim", 3, "catalog", {
      title: "Catalog",
      match: { titles: ["^Catalog"] },
      reserve: 1,
      lend: true,
      checkouts: { clone: 1 },
    });

    // 2026-11-30: the gate, filed into backlog by the person, and the nine catalog steps the lead queued behind it.
    const gate = createTicket(sim.db, "human:sim", {
      title: "Catalog: gate (wait for the loans API decision)",
      repo: "clone",
      status: "backlog",
    }).id;
    const steps = Array.from(
      { length: 9 },
      (_, i) => createTicket(sim.db, "agent:lead", { title: `Catalog step ${i + 1}`, repo: "clone", blockedBy: [gate] }).id,
    );
    // The ui stream's next wave, planned by the lead as a chain, then parked in backlog with no reason.
    const wave: string[] = [];
    for (const n of [1, 2, 3, 4])
      wave.push(createTicket(sim.db, "agent:lead", { title: `UI wave 4: part ${n}`, repo: "clone", blockedBy: wave.slice(-1) }).id);
    for (const id of wave) setStatus(sim.db, "agent:lead", id, "backlog");
    // A lead-filed ticket goes to todo; backlog needs a reason (radar new … --backlog --why "…").
    assert.throws(() => createTicket(sim.db, "agent:lead", { title: "UI wave 5", repo: "clone", status: "backlog" }), /reason|--why/);

    // What the lead hears, tick by tick.
    let cursor = (sim.db.prepare("SELECT COALESCE(MAX(seq), 0) AS s FROM events").get() as { s: number }).s;
    const heard: LeadItem[] = [];
    const listen = () => {
      const { items, last } = leadEvents(sim.db, cursor);
      cursor = last;
      heard.push(...items);
    };
    const tickFor = async (span: number) => {
      const end = sim.now() + span;
      while (sim.now() < end) {
        await sim.tick();
        listen();
        sim.advance(MIN);
      }
    };
    const about = (re: RegExp) => heard.filter((i) => re.test(i.text));

    // PRs whose checks fail: the follower queues a round on each, and a worker runs it.
    for (const n of [130, 131, 132, 133, 134, 135]) g(sim.w.clone, "branch", `radar/rd-${n}`);
    const failing = (ns: number[]) => {
      for (const n of ns) sim.pr(n, { checks: [{ name: "test", state: "fail", url: null }], updatedAt: new Date(sim.now()).toISOString() });
      sim.sync();
      return ns.map((n) => sim.prTicket(n) as string);
    };
    const passing = (ns: number[], rounds: string[]) => {
      for (const id of rounds) if (sim.get(id).status === "in_progress") sim.end(id, { done: true });
      for (const n of ns) sim.pr(n, { checks: [{ name: "test", state: "pass", url: null }], updatedAt: new Date(sim.now()).toISOString() });
      sim.sync();
    };

    // ---- 2026-12-03
    sim.advance(Temporal.Instant.from("2026-12-03T08:00:00Z").epochMilliseconds - sim.now());
    const morning = failing([130, 131]);
    await tickFor(1 * MIN);
    assert.deepEqual(sim.running().sort(), [...morning].sort(), "the rounds run (ui's and catalog's idle reserves lent to General)");
    // Within a tick: the gate has held the chain for three days, and both streams have had nothing going since.
    assert.equal(about(new RegExp(`9 todo tickets? .*blocked by ${gate}`)).length, 1, "the dead chain is news at once");
    assert.equal(about(/stream ui: nothing ready or running/).length, 1, "ui is starved: news at once");
    assert.equal(about(/stream catalog: nothing ready or running/).length, 1, "catalog is starved: news at once");
    assert.match(about(/stream ui: nothing ready or running/)[0]?.text ?? "", /backlog has 4 planned/, "it says what ui has to work with");
    assert.equal(
      about(new RegExp(`${wave[0]}.*parked|parked.*${wave[0]}`)).length,
      1,
      "the parked head of ui's chain is news (lead-filed, no blocker, no reason, over a day)",
    );
    await tickFor(24 * MIN);
    passing([130, 131], morning);
    await tickFor(95 * MIN); // to 10:00; nothing of General's is ready and its workers are idle
    const rounds = failing([132]);
    await tickFor(40 * MIN);
    passing([132], rounds);
    await tickFor(80 * MIN); // to 12:00

    // The person queues a ui ticket; it runs on ui's reserve and finishes. Ten minutes later ui is starved again.
    const polish = createTicket(sim.db, "human:sim", { title: "UI: header polish", repo: "clone" }).id;
    await tickFor(1 * MIN);
    assert.ok(sim.running().includes(polish), "it starts on ui's reserve");
    await tickFor(19 * MIN);
    sim.end(polish, { done: true });
    const idle = sim.now();
    await tickFor(15 * MIN);
    const again = about(/stream ui: nothing ready or running/);
    assert.equal(again.length, 2, "ui's second starvation is news too");
    assert.ok(
      (again[1]?.at ?? 0) - idle <= 11 * MIN,
      `within a tick of its ten minutes (${Math.round(((again[1]?.at ?? 0) - idle) / MIN)} min)`,
    );
    await tickFor(5 * 60 * MIN); // the rest of the day, quiet

    // Not more often than the rate limit: each stream's starved news only when its state changed, 30 minutes apart.
    for (const s of ["ui", "catalog", "General"]) {
      const at = about(new RegExp(`^(stream )?${s}: nothing ready`)).map((i) => i.at);
      for (let i = 1; i < at.length; i++)
        assert.ok(
          (at[i] as number) - (at[i - 1] as number) >= 30 * MIN,
          `${s}: reports ${Math.round(((at[i] as number) - (at[i - 1] as number)) / MIN)} min apart`,
        );
    }
    assert.equal(about(/stream ui: nothing ready or running/).length, 2, "ui: twice in the day, once per time it starved");
    assert.equal(about(/stream catalog: nothing ready or running/).length, 1, "catalog: once; its state never changed");
    assert.equal(about(new RegExp(`blocked by ${gate}`)).length, 1, "the dead chain: once");

    // ---- 2026-12-04: the busy version. Each wake carries every stream's news at once (one batch per tick).
    sim.advance(Temporal.Instant.from("2026-12-04T08:00:00Z").epochMilliseconds - sim.now());
    const footer = createTicket(sim.db, "human:sim", { title: "UI: footer", repo: "clone" }).id;
    await tickFor(1 * MIN);
    assert.ok(sim.running().includes(footer));
    await tickFor(19 * MIN);
    sim.end(footer, { done: true });
    const ended = sim.now();
    const busy = failing([133, 134, 135]);
    await tickFor(1 * MIN);
    assert.deepEqual(sim.running().sort(), [...busy].sort(), "PR rounds fill every worker, ui's lent reserve among them");
    const before = about(/stream ui: nothing ready or running/).length;
    await tickFor(15 * MIN);
    const busyDay = about(/stream ui: nothing ready or running/).slice(before);
    assert.equal(busyDay.length, 1, "ui is still reported starved, though no worker is free");
    assert.match(busyDay[0]?.text ?? "", /lent to General/, "and the news says where its reserved worker went");
    assert.ok((busyDay[0]?.at ?? 0) - ended <= 11 * MIN, "within a tick of its ten minutes");
    passing([133, 134, 135], busy);
    await tickFor(2 * MIN);
    void steps;
  },
} satisfies Incident & { run(sim: Sim): Promise<void> };
