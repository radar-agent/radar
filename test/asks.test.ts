// Answering a question never queues work: the answer goes on the ticket, the ticket stays where it is, and the lead
// hears it and decides whether the ticket runs (only the lead and the person queue work).
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { event } from "../src/data/db.ts";
import { answerAsk, createAsk } from "../src/inbox/asks.ts";
import { checkInvariants } from "../src/invariants/invariants.ts";
import { leadEvents, takeNews } from "../src/lead/wake.ts";
import { advanceClock, nowMs, setClock } from "../src/lib/time.ts";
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

test("the lead's own answer, from its attended session, isn't news to it as the person's", () => {
  const t = createTicket(w.db, "human:me", { title: "waiting" });
  const ask = createAsk(w.db, `agent:worker-${t.id}`, {
    ticket: t.id,
    question: "Which one?",
    options: [{ choice: "a" }, { choice: "b" }],
  });
  const before = leadEvents(w.db, 0).last;
  answerAsk(w.db, "human:me via lead", ask.id, { choice: 1 });
  const news = leadEvents(w.db, before)
    .items.map((i) => i.text)
    .join("\n");
  assert.doesNotMatch(news, /the person answered/);
});

test("radar events --wait --kinds: only news of a chosen kind ends the wait; what it shows is all the news", async () => {
  const t = createTicket(w.db, "human:me", { title: "some work" });
  await takeNews(w.db, 0, { wait: false, peek: false, until: null }); // the lead's cursor starts here
  event(w.db, "conductor", "pr_settled", null, {
    pr: "acme/app#1",
    url: "https://example.test/1",
    waiting: "approved and green",
    head: "a1",
  });
  let done = false;
  const waiting = takeNews(w.db, 0, { wait: true, peek: false, until: nowMs() + 20_000, kinds: ["asked"] }).then((x) => {
    done = true;
    return x;
  });
  await new Promise((r) => setTimeout(r, 2_500));
  assert.equal(done, false, "a PR settling isn't what it waits for");
  createAsk(w.db, `agent:worker-${t.id}`, { ticket: t.id, question: "Which way?" });
  const items = await waiting;
  assert.deepEqual(
    items.map((i) => i.kind),
    ["pr_settled", "asked"],
  );
  const skip = await takeNews(w.db, 0, { wait: false, peek: true, until: null, skip: ["pr_settled"] });
  assert.deepEqual(skip, [], "read: nothing new");
});

test("an ask that replaces the one about its subject isn't asking it again; the same question while the first waits is", () => {
  const t = createTicket(w.db, "human:me", { title: "a review to post" });
  setClock(Date.parse("2026-12-22T10:00:00Z"));
  try {
    const draft = (head: string) =>
      createAsk(w.db, `agent:worker-${t.id}`, {
        ticket: t.id,
        question: "Post Radar's review of acme/app#7?",
        context: [`review-draft:acme/app#7|${head}`],
        supersedes: "review-draft:acme/app#7",
      });
    const first = draft("a1");
    advanceClock(60_000);
    const second = draft("b2");
    assert.notEqual(second.id, first.id);
    // The old ask is withdrawn in the same transaction, a few milliseconds after the new one is filed.
    w.db.prepare("UPDATE asks SET answered_at = answered_at + 12 WHERE id = ?").run(first.id);
    assert.deepEqual(
      checkInvariants(w.db, 0, ["ask-not-repeated"]).map((v) => v.what),
      [],
      "a redrafted review replaces its ask",
    );
    advanceClock(60_000);
    const again = createAsk(w.db, `agent:worker-${t.id}`, { ticket: t.id, question: "Post Radar's review of acme/app#7?" });
    assert.equal(again.id, second.id, "the same question while it waits is that ask");
    w.db
      .prepare(
        "INSERT INTO asks (id, ticket, question, asked_by, created_at, for_whom) VALUES ('ask-dup', ?, ?, 'agent:lead', ?, 'person')",
      )
      .run(t.id, "Post Radar's review of acme/app#7?", nowMs());
    assert.equal(checkInvariants(w.db, 0, ["ask-not-repeated"]).length, 1, "a second open ask with the same question still breaks it");
  } finally {
    setClock(null);
  }
});
