// Answering a question never queues work: the answer goes on the ticket, the ticket stays where it is, and the lead
// hears it and decides whether the ticket runs (only the lead and the person queue work).
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { answerAsk, createAsk } from "../src/inbox/asks.ts";
import { leadEvents } from "../src/lead/wake.ts";
import { createTicket, getTicket } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

test("answering an ask records the answer on its ticket and leaves the ticket where it is; the lead hears it", () => {
  for (const status of ["backlog", "review"] as const) {
    const t = createTicket(w.db, "human:me", { title: `waiting in ${status}` });
    w.db.prepare("UPDATE tickets SET status = ? WHERE id = ?").run(status, t.id); // where a worker leaves one that asks
    const ask = createAsk(w.db, `agent:worker-${t.id}`, {
      ticket: t.id,
      question: "Is ALCOA still in?",
      options: [{ choice: "yes" }, { choice: "no" }],
    });
    const before = leadEvents(w.db, 0).last;
    answerAsk(w.db, "human:me", ask.id, { choice: 1 });
    const after = getTicket(w.db, t.id);
    assert.equal(after?.status, status, "answering isn't queueing");
    assert.match(after?.handoff ?? "", /answered "Is ALCOA still in\?": no/);
    const news = leadEvents(w.db, before)
      .items.map((i) => i.text)
      .join("\n");
    assert.match(news, new RegExp(`the person answered ${ask.id} on ${t.id}.*: “no”`));
    assert.match(news, new RegExp(`still ${status}\\. If it should run on that answer: radar status ${t.id} todo`));
  }
});
