import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test } from "node:test";
import { MIGRATIONS, openDb } from "../src/data/db.ts";
import { answerAsk, createAsk, escalateAsk, escalateStale, getAsk, listAsks, requeueAnswered, withdrawAsk } from "../src/inbox/asks.ts";
import { createTicket, getTicket, patchTicket } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

/** A ticket its worker handed back to wait on an ask, as askFromWorker leaves it. */
function waiting(question = "Which way?") {
  const t = createTicket(w.db, "human:t", { title: "Some work", status: "todo" });
  const ask = createAsk(w.db, `agent:worker-${t.id}`, { ticket: t.id, question });
  // The state askFromWorker leaves (the replay in test/incidents/answered-ask-waits.ts drives the real path).
  w.db
    .prepare("UPDATE tickets SET status = 'review', outcome = 'asked', handoff = ? WHERE id = ?")
    .run(`Asked: ${question} (${ask.id})`, t.id);
  return { t, ask };
}

test("a withdrawn last ask requeues too, and only a ticket that stopped to ask is requeued", () => {
  const { t, ask } = waiting();
  withdrawAsk(w.db, "agent:lead", ask.id, "worked it out");
  assert.equal(getTicket(w.db, t.id)?.status, "todo");

  // A ticket handed back for review with an ask about it filed separately stays the lead's call.
  const other = createTicket(w.db, "human:t", { title: "Reviewed work", status: "todo" });
  w.db.prepare("UPDATE tickets SET status = 'review' WHERE id = ?").run(other.id);
  const q = createAsk(w.db, "agent:lead", { ticket: other.id, question: "Ship it?" });
  answerAsk(w.db, "human:t", q.id, { text: "yes" });
  assert.equal(getTicket(w.db, other.id)?.status, "review");
});

test("leaving review by any path ends the wait, so a later hand-back isn't requeued by mistake", () => {
  const { t, ask } = waiting();
  patchTicket(w.db, "human:t", t.id, { status: "done" });
  assert.equal(getTicket(w.db, t.id)?.outcome, null, "the trigger cleared it");
  answerAsk(w.db, "human:t", ask.id, { text: "later" });
  w.db.prepare("UPDATE tickets SET status = 'review' WHERE id = ?").run(t.id);
  assert.deepEqual(requeueAnswered(w.db, "conductor"), []);
  assert.equal(getTicket(w.db, t.id)?.status, "review");
});

test("the conductor's sweep picks up a ticket whose answers are in but wasn't requeued", () => {
  const { t, ask } = waiting();
  // Answered by a path that didn't requeue: the sweep still finds it.
  w.db.prepare("UPDATE asks SET status = 'answered', answer = 'A' WHERE id = ?").run(ask.id);
  assert.deepEqual(requeueAnswered(w.db, "conductor"), [t.id]);
  assert.equal(getTicket(w.db, t.id)?.status, "todo");
  assert.deepEqual(requeueAnswered(w.db, "conductor"), [], "once");
});

test("migration 36 marks tickets already waiting on an ask, and only those", () => {
  const dir = mkdtempSync(join(tmpdir(), "radar-mig-"));
  try {
    const path = join(dir, "old.db");
    const old = new DatabaseSync(path);
    for (const m of MIGRATIONS.slice(0, 35)) old.exec(m);
    old.exec("PRAGMA user_version = 35");
    const ins = old.prepare(
      "INSERT INTO tickets (id, title, status, handoff, created_by, created_at, updated_at) VALUES (?, 't', ?, ?, 'human:t', 0, 0)",
    );
    ins.run("rd-asked", "review", "Asked: How should AT-1 be evidenced? (ask-1)");
    ins.run("rd-built", "review", "Built it; tests pass.");
    ins.run("rd-shelved", "backlog", "Asked: Skip it? (ask-2)");
    old.close();
    const db = openDb(path);
    const outcome = (id: string) => (db.prepare("SELECT outcome FROM tickets WHERE id = ?").get(id) as { outcome: string | null }).outcome;
    assert.equal(outcome("rd-asked"), "asked");
    assert.equal(outcome("rd-built"), null);
    assert.equal(outcome("rd-shelved"), null, "one someone moved off review stays where they put it");
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a worker's ask is the lead's first; the lead's own, and Radar's, are the person's", () => {
  const t = createTicket(w.db, "human:t", { title: "Some work", status: "todo" });
  assert.equal(createAsk(w.db, `agent:worker-${t.id}`, { ticket: t.id, question: "Which token?" }).for_whom, "lead");
  assert.equal(createAsk(w.db, "agent:stepback", { question: "Split it?" }).for_whom, "lead");
  assert.equal(createAsk(w.db, "agent:lead", { question: "Ship the beta?" }).for_whom, "person");
  assert.equal(createAsk(w.db, "conductor", { question: "Post this review?" }).for_whom, "person");
  assert.deepEqual(
    listAsks(w.db, { status: "open", for: "lead" })
      .map((a) => a.question)
      .sort(),
    ["Split it?", "Which token?"],
  );
});

test("the lead answers workers' asks, never the person's; workers answer none", () => {
  const { t, ask } = waiting();
  const mine = createAsk(w.db, "agent:lead", { question: "Ship the beta?" });
  assert.throws(() => answerAsk(w.db, "agent:lead", mine.id, { text: "yes" }), /person's inbox: theirs/);
  assert.throws(
    () => answerAsk(w.db, `agent:worker-${t.id}`, ask.id, { text: "the read token" }),
    /answered by your lead \(today, Radar\) or the person/,
  );
  answerAsk(w.db, "agent:lead", ask.id, { text: "The read-only deploy token; the brief says no writes" });
  assert.equal(getTicket(w.db, t.id)?.status, "todo", "and its ticket runs on the lead's answer");
});

test("the lead passes one on with why; one it leaves goes on by itself after askLeadMs", () => {
  const a = waiting("Delete the 10 orphaned cost rows?").ask;
  assert.throws(() => escalateAsk(w.db, "agent:lead", a.id, ""), /say why/);
  assert.throws(() => escalateAsk(w.db, `agent:worker-x`, a.id, "mine"), /only the lead/);
  const e = escalateAsk(w.db, "agent:lead", a.id, "Deleting cost history is theirs: no rule covers it. I'd keep them.", {
    recommend: null,
  });
  assert.equal(e.for_whom, "person");
  assert.match(e.escalated_why ?? "", /no rule covers it/);
  assert.throws(() => escalateAsk(w.db, "agent:lead", a.id, "again"), /already in the person's inbox/);

  const b = waiting("Which region?").ask;
  const at = b.created_at;
  assert.deepEqual(escalateStale(w.db, 20 * 60_000, at + 19 * 60_000), [], "not yet");
  assert.deepEqual(escalateStale(w.db, 20 * 60_000, at + 20 * 60_000), [b.id]);
  assert.match(getAsk(w.db, b.id)?.escalated_why ?? "", /didn't answer it within 20 minutes/);
  const c = waiting("Which port?").ask;
  assert.deepEqual(escalateStale(w.db, 0, c.created_at), [c.id], "0: straight to the person");
});

test("the same question asked again on a ticket while the first waits returns the first; once answered, it may be asked again", () => {
  const { t, ask } = waiting("Close it?");
  const again = createAsk(w.db, `agent:worker-${t.id}`, { ticket: t.id, question: "Close it? " });
  assert.equal(again.id, ask.id, "no second ask");
  assert.equal(listAsks(w.db, { ticket: t.id }).length, 1);
  assert.notEqual(createAsk(w.db, "agent:lead", { ticket: t.id, question: "Another question" }).id, ask.id);
  answerAsk(w.db, "agent:lead", ask.id, { text: "yes" });
  assert.notEqual(createAsk(w.db, `agent:worker-${t.id}`, { ticket: t.id, question: "Close it?" }).id, ask.id);
});

test("an answer doesn't requeue a ticket that was cancelled while its ask waited", () => {
  const { t, ask } = waiting();
  patchTicket(w.db, "agent:lead", t.id, { status: "cancelled" });
  answerAsk(w.db, "agent:lead", ask.id, { text: "never mind: it's already on main" });
  assert.equal(getTicket(w.db, t.id)?.status, "cancelled");
});
