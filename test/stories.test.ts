// The story writer (src/stories/writer.ts): a ticket's story is due when something changes the picture, ready at the
// next moment or after a quiet spell, and rewritten from the whole record as one current account. The writer's own
// rewrite doesn't make it due again; a section it leaves out is kept and one it nulls comes out; what it reads names no
// Radar ids; a rewrite that fails is tried again later, then left.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { type Harness, NO_USAGE, type RunResult } from "../src/harness/harness.ts";
import type { AgentCtx } from "../src/harness/index.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { nowMs } from "../src/lib/time.ts";
import * as due from "../src/stories/data/story-due.ts";
import {
  MAX_TRIES,
  markDue,
  plain,
  QUIET_MS,
  ready,
  rewriteStory,
  STORYTELLER,
  storyInput,
  worthStory,
  writeDue,
} from "../src/stories/writer.ts";
import { noteStory, setStory, storyOf } from "../src/tasks/story.ts";
import { createTicket, getTicket, setStatus } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => {
  w = world();
});
afterEach(() => w.cleanup());

const LEAD = "agent:lead";
const WORKER = "agent:worker-x";

/** A stand-in for the storyteller: answers each `reply` in turn (an Error fails the run), and keeps what it was given. */
function writer(...replies: (unknown | Error)[]): { c: AgentCtx; inputs: string[] } {
  const inputs: string[] = [];
  const h = {
    name: "claude",
    available: () => true,
    runHeadless: (o: { prompt: string }): RunResult => {
      inputs.push(o.prompt);
      const r = replies.length > 1 ? replies.shift() : replies[0];
      if (r instanceof Error) return { ok: false, text: "", usage: NO_USAGE, model: null, ms: 1, error: r.message };
      return { ok: true, text: JSON.stringify(r), usage: NO_USAGE, model: null, ms: 1, reply: r };
    },
    interactiveCommand: () => [],
    streamCommand: () => ({ argv: [], parse: () => null }),
  } as unknown as Harness;
  return { c: { db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off"), harness: h }, inputs };
}

function filed() {
  markDue(w.db); // the first pass only sets its place
  const t = createTicket(w.db, LEAD, {
    title: "Exports retry when the database is busy",
    brief: "Month-end exports fail when the database is busy.",
    acceptance: ["A busy export retries once"],
  });
  setStory(w.db, LEAD, t.id, { summary: "Exports fail at month end.", approach: "Retry in the worker." });
  return t;
}

test("a change waits for a quiet spell; a moment makes it ready at once; the writer's own rewrite isn't a change", () => {
  const t = filed();
  markDue(w.db);
  // Filing is a moment: a new ticket's story is written at once.
  assert.deepEqual(ready(w.db), [t.id]);
  due.remove(w.db, t.id);

  setStory(w.db, WORKER, t.id, { cause: "The export holds a lock the nightly job also takes." });
  noteStory(w.db, WORKER, t.id, "Reproduced with two exports at once: the second fails within 5 s.", "evidence");
  markDue(w.db);
  assert.deepEqual(ready(w.db), [], "changes alone wait");
  assert.deepEqual(ready(w.db, nowMs() + QUIET_MS + 1), [t.id], "until the quiet spell is over");

  setStatus(w.db, LEAD, t.id, "cancelled", { reason: "the nightly job moved" });
  markDue(w.db);
  assert.deepEqual(ready(w.db), [t.id], "done or cancelled is a moment");
  assert.equal(due.get(w.db, t.id)?.moment, "it's cancelled");

  due.remove(w.db, t.id);
  setStory(w.db, STORYTELLER, t.id, { summary: "Month-end exports no longer fail." });
  markDue(w.db);
  assert.equal(due.get(w.db, t.id), undefined, "its own rewrite doesn't make it due again");
});

test("the rewrite replaces what it writes, keeps what it leaves out and takes out what it nulls", () => {
  const t = filed();
  setStory(w.db, WORKER, t.id, { risk: "A retry could send an export twice.", outcome: "Retries in the worker." });
  const { c, inputs } = writer({
    sections: {
      summary: "Month-end exports failed when the nightly job held the database. They now wait and retry in the queue.",
      approach: "Retry in the queue, so a retry can't send an export twice.",
      risk: null,
    },
    changed: "the approach moved to the queue; the double-send risk is settled",
  });
  const r = rewriteStory(c, t.id);
  assert.deepEqual(r.sections.sort(), ["approach", "risk", "summary"]);
  assert.deepEqual(storyOf(w.db, t.id), {
    summary: "Month-end exports failed when the nightly job held the database. They now wait and retry in the queue.",
    approach: "Retry in the queue, so a retry can't send an export twice.",
    outcome: "Retries in the worker.",
  });
  assert.match(inputs[0] ?? "", /Retry in the worker\./);
  assert.match(inputs[0] ?? "", /set by worker-x/);
  const ev = w.db.prepare("SELECT actor, payload FROM events WHERE kind = 'story_rewritten'").get() as { actor: string; payload: string };
  assert.equal(ev.actor, STORYTELLER);
  assert.match(ev.payload, /double-send risk is settled/);
});

test("what the writer reads names no Radar ids, and it may not write one either", () => {
  const t = filed();
  const other = createTicket(w.db, LEAD, { title: "Move the nightly job" });
  noteStory(w.db, WORKER, t.id, "Found while fixing the nightly job's schedule (see the other task).", "evidence");
  w.db.prepare("UPDATE tickets SET handoff = ? WHERE id = ?").run(`Done; the lock is also taken by ${other.id}.`, t.id);
  const text = storyInput(w.db, getTicket(w.db, t.id) as NonNullable<ReturnType<typeof getTicket>>);
  assert.doesNotMatch(text, /\brd-[a-z0-9]{6}\b/);
  assert.match(text, /also taken by another task/);
  assert.equal(plain("see ask-abc123 and f-1a2b3c"), "see a question and a review finding");

  const { c } = writer({ sections: { summary: `Fixed beside ${other.id}.` }, changed: "x" });
  assert.throws(() => rewriteStory(c, t.id), /Radar's internal ids|internal ids/);
  assert.equal(storyOf(w.db, t.id).summary, "Exports fail at month end.", "nothing written");
});

test("a rewrite that fails goes back on the list for later, and after MAX_TRIES is left until the story changes again", () => {
  const t = filed();
  const { c } = writer(new Error("the model is overloaded"));
  let now = nowMs();
  for (let i = 1; i <= MAX_TRIES; i++) {
    const r = writeDue(c, now);
    assert.equal(r.failed.length, 1, `try ${i}`);
    const row = due.get(w.db, t.id);
    if (i < MAX_TRIES) {
      assert.equal(row?.tries, i);
      assert.ok((row?.next_at ?? 0) > now, "not tried again at once");
      assert.deepEqual(ready(w.db, now), []);
      now = (row?.next_at ?? 0) + 1;
    } else assert.equal(row, undefined, "given up");
  }
  const gaveUp = w.db.prepare("SELECT payload FROM events WHERE kind = 'story_rewrite_failed' ORDER BY seq DESC").get() as {
    payload: string;
  };
  assert.match(gaveUp.payload, /"gaveUp":true/);
});

test("a ticket that works on someone else's story gets none of its own", () => {
  markDue(w.db);
  const research = createTicket(w.db, LEAD, { title: "Why do exports fail?", brief: "Find out.", stage: "research" });
  assert.equal(worthStory(w.db, research), false);
  markDue(w.db);
  assert.deepEqual(ready(w.db), [], "dropped from the list");
  assert.equal(due.get(w.db, research.id), undefined);
  const epic = createTicket(w.db, LEAD, { title: "Exports at month end", type: "epic", brief: "Everything about month-end exports." });
  assert.equal(worthStory(w.db, epic), true);
});
