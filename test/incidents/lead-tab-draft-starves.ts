import assert from "node:assert/strict";
import { leadEvents } from "../../src/lead/wake.ts";
import { PLAN_ROLE } from "../../src/tasks/planpass.ts";
import { createStream } from "../../src/tasks/streams.ts";
import { createTicket, relationsOf, setStatus } from "../../src/tasks/tickets.ts";
import type { Incident, Sim } from "../sim.ts";

const MIN = 60_000;

// A starved stream at autonomy 3 plans its own next batch: nothing waits on the lead's session.
export default {
  id: "lead-tab-draft-starves",
  incident:
    "2026-12-07: text sat in the lead's input box for three and a half hours, read as the person's unsent draft (most likely Claude Code's faint suggested prompt: see lead-wake-suggestion); the waker never typed over it, so the lead never heard that three streams had starved with planned work in backlog, and nothing was queued.",
  start: { start: "2026-12-07T19:00:00Z", poolSize: 4, maxWorkers: 3, autonomy: 3 },
  async run(sim) {
    createStream(sim.db, "human:sim", 3, "ui", {
      title: "The UI",
      match: { titles: ["^UI"] },
      reserve: 1,
      lend: true,
      checkouts: { clone: 1 },
    });
    sim.db
      .prepare("UPDATE streams SET goal = ?, milestone = ? WHERE name = 'ui'")
      .run("A faster record page", "Record detail form shipped");
    // Planned work the lead filed earlier, parked in backlog with reasons that no longer hold; a worker's proposal.
    const [form, panel, empty] = ["UI: record detail form", "UI: test criteria panel", "UI: empty states"].map(
      (title) => createTicket(sim.db, "agent:lead", { title, repo: "clone", status: "backlog", backlogWhy: "after the header lands" }).id,
    ) as [string, string, string];
    const proposal = createTicket(sim.db, "agent:worker-rd-0001", { title: "UI: debounce the search box", repo: "clone" }).id;
    assert.equal(sim.get(proposal).status, "backlog", "a worker's filing is a proposal");

    // The lead is in the person's hands: nothing it would do happens. Only the conductor ticks.
    const tickFor = async (span: number) => {
      const end = sim.now() + span;
      while (sim.now() < end) {
        await sim.tick();
        sim.advance(MIN);
      }
    };
    const passes = () =>
      sim.db.prepare("SELECT id, status FROM tickets WHERE role = ? ORDER BY created_at").all(PLAN_ROLE) as {
        id: string;
        status: string;
      }[];

    await tickFor(12 * MIN);
    const [pass] = passes();
    assert.ok(pass, "ui starved: the conductor filed a plan pass, with no lead involved");
    assert.equal(sim.get(pass.id).status, "in_progress", "and it runs at once, on ui's own reserve");
    assert.match(sim.get(pass.id).brief, /Milestone: Record detail form shipped/);
    assert.match(sim.get(pass.id).brief, new RegExp(`${form} P2 UI: record detail form`));
    assert.match(sim.get(pass.id).brief, new RegExp(`Proposals in backlog \\(1\\)[\\s\\S]*${proposal}`));

    // A batch the code can't apply goes back to the planner while it still runs, every problem at once.
    const bad = sim.handBack(pass.id, {
      handoff: '```json\n{"why": "x", "batch": [{"id": "rd-nope00"}, {"title": "UI: no brief"}]}\n```',
    });
    assert.equal(bad.done, "refused");
    assert.match((bad as { why: string }).why, /no ticket rd-nope00.*needs a "brief"/);
    assert.equal(sim.get(pass.id).status, "in_progress");

    // The planner's batch: the form first, then the panel after it; the proposal accepted; one new ticket after the form.
    const plan = {
      why: "the form is the milestone; the panel and the search fix can follow it",
      batch: [
        { id: form },
        { id: panel, after: [form] },
        { id: proposal },
        {
          key: "a",
          title: "UI: form validation messages",
          brief: "Show each field's error under it; done when the form test covers it.",
          repo: "clone",
          after: [form],
        },
      ],
    };
    const ok = sim.handBack(pass.id, { handoff: `Form first.\n\n\`\`\`json\n${JSON.stringify(plan)}\n\`\`\`` });
    assert.equal(ok.done, "finished");
    assert.equal(sim.get(pass.id).status, "done");
    for (const id of [form, panel, proposal]) assert.equal(sim.get(id).status, "todo", `${id} is queued`);
    assert.ok(!sim.get(proposal).labels.includes("proposed"), "the accepted proposal runs like any ticket");
    assert.equal(sim.get(empty).status, "backlog", "what the planner left stays");
    const made = sim.db.prepare("SELECT id, stream, status FROM tickets WHERE title = 'UI: form validation messages'").get() as {
      id: string;
      stream: string;
      status: string;
    };
    assert.deepEqual([made.stream, made.status], ["ui", "todo"], "the new ticket is filed into ui, queued");
    const blocks = (id: string) =>
      relationsOf(sim.db, id)
        .filter((r) => r.kind === "blocks" && r.dst === id)
        .map((r) => r.src);
    assert.deepEqual(blocks(panel), [form]);
    assert.deepEqual(blocks(made.id), [form]);

    const started = await sim.nextStart();
    assert.ok(started.includes(form) || started.includes(proposal), "the batch's ready work starts on the next tick");

    // The lead hears what was queued, as news that never wakes it.
    const { items } = leadEvents(sim.db, 0);
    const news = items.filter((i) => i.kind === "plan_applied");
    assert.equal(news.length, 1);
    assert.ok(news[0]?.quiet, "quiet: it rides with the lead's next news, never a wake");
    assert.match(news[0]?.text ?? "", /queued 4 in stream ui/);
    assert.ok(!items.some((i) => /stream ui: nothing ready/.test(i.text)), "nothing asked the lead to plan ui");

    // The batch runs: each run hands back, and the person approves it. Then ui starves again, and its next plan pass
    // (after starved news' 30-minute spacing) finds nothing worth starting.
    for (let i = 0; i < 12; i++) {
      for (const id of sim.running()) if (id !== pass.id) sim.end(id, { done: true });
      for (const t of sim.db.prepare("SELECT id FROM tickets WHERE status = 'review' AND title LIKE 'UI%'").all() as { id: string }[])
        setStatus(sim.db, "human:sim", t.id, "done");
      await tickFor(2 * MIN);
    }
    await tickFor(40 * MIN);
    const second = passes().at(-1);
    assert.ok(second && second.id !== pass.id && sim.get(second.id).status === "in_progress", "a second plan pass");
    sim.handBack(second.id, { handoff: '```json\n{"why": "empty states wait on the design review", "batch": []}\n```' });
    // Nothing changed: no third pass, and the lead hears once that the stream needs it.
    await tickFor(90 * MIN);
    assert.equal(passes().length, 2, "no plan pass again until something changes");
    const after = leadEvents(sim.db, 0).items;
    assert.equal(after.filter((i) => /stream ui: nothing ready.*last plan pass found nothing/.test(i.text)).length, 1);
    // Something changes (a new planned ticket), and ui plans for itself again.
    createTicket(sim.db, "human:sim", { title: "UI: print view", repo: "clone", status: "backlog" });
    await tickFor(45 * MIN);
    assert.equal(passes().length, 3, "its state changed: a new plan pass");
  },
} satisfies Incident & { run(sim: Sim): Promise<void> };
