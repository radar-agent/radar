import assert from "node:assert/strict";
import { consoleLogger } from "../../src/lib/log.ts";
import { getRepo, landing } from "../../src/pool/repos.ts";
import { perform } from "../../src/resources/registry.ts";
import { createStream, streamOf } from "../../src/tasks/streams.ts";
import { createTicket, type Ticket } from "../../src/tasks/tickets.ts";
import { g } from "../helpers.ts";
import type { Incident } from "../sim.ts";

const MIN = 60_000;
const TRUNK = "radar/ui--trunk";

// A stream with a trunk that lands locally: every ticket that joins it, however it's filed, starts from the trunk and
// lands back on it. One filed with no base of its own takes the stream's default base.
export default {
  id: "stream-tickets-strand",
  incident:
    "2026-12-15: the ui stream builds on a local trunk and lands locally, but its plan passes and its workers' follow-ups filed tickets with no base: twenty in a day started from main, where their work stranded, or matched no stream at all and opened pull requests on main.",
  start: { start: "2026-12-15T09:00:00Z", poolSize: 4, maxWorkers: 3, autonomy: 3 },
  async run(sim) {
    g(sim.w.clone, "branch", TRUNK);
    createStream(sim.db, "human:sim", 3, "ui", {
      title: "The UI",
      match: { bases: [TRUNK] },
      reserve: 1,
      checkouts: { clone: 1 },
      land: "local",
      default_base: TRUNK,
      goal: "A faster record page",
      milestone: "Record detail form shipped",
    });
    const repo = getRepo(sim.db, "clone");
    const where = (id: string) => {
      const t = sim.get(id) as Ticket;
      return { base: t.base, stream: streamOf(sim.db, t).stream, land: landing(sim.db, repo, t).land };
    };
    const inUi = { base: TRUNK, stream: "ui", land: "local" };

    // ui runs dry: the conductor files a plan pass in the stream, and its batch is filed into ui with no base.
    const tickFor = async (span: number) => {
      const end = sim.now() + span;
      while (sim.now() < end) {
        await sim.tick();
        sim.advance(MIN);
      }
    };
    await tickFor(12 * MIN);
    const pass = sim.db.prepare("SELECT id FROM tickets WHERE stage = 'stream-plan'").get() as { id: string } | undefined;
    assert.ok(pass, "ui starved: a plan pass");
    const plan = {
      why: "the form is the milestone",
      batch: [
        { key: "a", title: "Record detail form", brief: "Build the form; done when its test passes.", repo: "clone" },
        { title: "Form validation messages", brief: "Show each field's error under it.", repo: "clone", after: ["a"] },
      ],
    };
    assert.equal(sim.handBack(pass.id, { handoff: `\`\`\`json\n${JSON.stringify(plan)}\n\`\`\`` }).done, "finished");
    const titled = (title: string) => (sim.db.prepare("SELECT id FROM tickets WHERE title = ?").get(title) as { id: string }).id;
    const form = titled("Record detail form");
    const messages = titled("Form validation messages");
    assert.deepEqual(where(form), inUi, "the plan pass's ticket starts from ui's trunk and lands on it");
    assert.deepEqual(where(messages), inUi);

    // The form runs on ui's reserve; its worker turns up more work and files it (radar new --discovered-from).
    assert.deepEqual(await sim.nextStart(), [form], "it starts on its trunk");
    const worker = { db: sim.db, home: sim.w.home, cfg: sim.c.cfg, log: consoleLogger("t", "off"), actor: `agent:worker-${form}` };
    const found = perform(worker, "ticket", "create", { input: { title: "Debounce the search box", discovered_from: form } }) as {
      id: string;
    };
    assert.equal(sim.get(found.id).status, "backlog", "a worker's filing is a proposal");
    assert.deepEqual(where(found.id), inUi, "the follow-up is ui's work, on ui's trunk");

    // The lead files into the stream by hand, and once with a base of its own.
    const lead = { ...worker, actor: "agent:lead" };
    const byHand = perform(lead, "ticket", "create", { input: { title: "Empty states", repo: "clone", stream: "ui" } }) as { id: string };
    assert.deepEqual(where(byHand.id), inUi);
    const onMain = perform(lead, "ticket", "create", {
      input: { title: "Hotfix the header", repo: "clone", stream: "ui", base: "main" },
    }) as { id: string };
    assert.equal(sim.get(onMain.id).base, "main", "a --base of its own wins");

    // Work filed with no stream and no base stays General's, on the repo's base.
    const general = createTicket(sim.db, "agent:lead", { title: "Fix the login bug", repo: "clone" }).id;
    assert.deepEqual(where(general), { base: null, stream: null, land: "pr" });
  },
} satisfies Incident;
