// A worker that asks about its own ticket keeps its checkout until its agent exits: it may still have processes there.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { askFromWorker, finishRun } from "../src/conductor/worker.ts";
import { NO_USAGE } from "../src/harness/harness.ts";
import { answerAsk } from "../src/inbox/asks.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { lease, slotOfTicket } from "../src/pool/pool.ts";
import { addRepo } from "../src/pool/repos.ts";
import { finish } from "../src/tasks/finish.ts";
import { claim, createTicket, getTicket } from "../src/tasks/tickets.ts";
import { NO_BUDGET, type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());
const released = (id: string) =>
  (w.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'slot_released' AND ticket = ?").get(id) as { n: number }).n;

test("an ask frees the worker's checkout when its agent exits, not before, and exactly once", () => {
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const t = createTicket(w.db, "human:me", { title: "Run the QA suite", repo: "clone" });
  const { epoch } = claim(w.db, "conductor", t.id, `worker-${t.id}`, w.cfg.leaseMs);
  lease(w.pc, t.id, { deps: false });
  const wc = { db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off") };
  askFromWorker(wc, `agent:worker-${t.id}`, { ticket: t.id, question: "Which fixture set?" }, { ticket: t.id, epoch });
  assert.equal(getTicket(w.db, t.id)?.status, "review");
  assert.equal(getTicket(w.db, t.id)?.outcome, "asked");
  assert.ok(slotOfTicket(w.db, t.id), "the agent still runs in it: no other ticket may lease it yet");
  assert.equal(released(t.id), 0);
  finishRun(wc, t.id, epoch, {
    code: 0,
    session: null,
    why: "",
    harnessError: "",
    stopped: null,
    lastWords: "",
    steps: [],
    usage: NO_USAGE,
    model: null,
    ms: 60_000,
    cwd: null,
    quick: false,
  });
  assert.equal(slotOfTicket(w.db, t.id), null, "the agent exited: the checkout is free");
  assert.equal(released(t.id), 1);
  assert.equal(getTicket(w.db, t.id)?.status, "review", "still waiting on the answer");
});

test("an answer stays in the handoff, through another ask and a stopped run, until the worker hands back", () => {
  const t = createTicket(w.db, "human:me", { title: "Run the QA suite" });
  const wc = { db: w.db, home: w.home, cfg: { ...w.cfg, budget: NO_BUDGET }, log: consoleLogger("t", "off") };
  const start = () => claim(w.db, "conductor", t.id, `worker-${t.id}`, w.cfg.leaseMs).epoch;
  const handoff = () => getTicket(w.db, t.id)?.handoff ?? "";
  const ask = (epoch: number, question: string) =>
    askFromWorker(wc, `agent:worker-${t.id}`, { ticket: t.id, question }, { ticket: t.id, epoch });

  answerAsk(w.db, "human:me", ask(start(), "Which fixture set?").id, { text: "The small one.\nIt has every case." });
  assert.match(handoff(), /answered "Which fixture set\?": The small one/);
  const second = ask(start(), "And which browser?");
  assert.match(handoff(), /The small one[\s\S]*Asked: And which browser\?/, "a second ask doesn't replace the first answer");
  answerAsk(w.db, "human:me", second.id, { text: "Firefox." });

  const epoch = start();
  finishRun(wc, t.id, epoch, {
    code: 143,
    session: null,
    why: "",
    harnessError: "",
    stopped: "it said nothing for 20 minutes",
    stopKind: "idle",
    lastWords: "",
    steps: [],
    usage: NO_USAGE,
    model: null,
    ms: 60_000,
    cwd: null,
    quick: false,
  });
  assert.match(handoff(), /^The last run was stopped[\s\S]*The small one[\s\S]*Firefox\.$/, "nor does a run that was stopped");

  w.db.prepare("UPDATE tickets SET defer_until = NULL WHERE id = ?").run(t.id); // its wait before the next try
  finish(wc, `agent:worker-${t.id}`, t.id, start(), "review", { handoff: "All green." });
  assert.equal(handoff(), "All green.");
});
