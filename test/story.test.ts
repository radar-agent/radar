// A ticket's story (src/tasks/story.ts): its description for people, in sections each replaced whole so it never holds
// an outdated sentence, with its acceptance list as requirements ticked as met; and its notes, evidence that only
// accumulates. Neither may name Radar's ids. What a worker reads, what `radar new --story` files, and what `radar show`
// prints.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { parse } from "../src/cli/args.ts";
import newCommand from "../src/cli/commands/new.ts";
import storyCommand from "../src/cli/commands/story.ts";
import type { Ctx } from "../src/cli/context.ts";
import { compile } from "../src/context/compile.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { meetAcceptance, noteStory, notesOf, parseStory, renderStory, setStory, storyOf } from "../src/tasks/story.ts";
import { createTicket, getTicket } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => {
  w = world();
});
afterEach(() => w.cleanup());

const LEAD = "agent:lead";
const ctx = (): Ctx => ({ db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off"), actor: LEAD }) as unknown as Ctx;
const events = (kind: string) => w.db.prepare("SELECT payload FROM events WHERE kind = ? ORDER BY seq").all(kind) as { payload: string }[];

test("a section is replaced, never appended to; an empty one comes out; each change is one event naming what changed", () => {
  const t = createTicket(w.db, LEAD, { title: "Exports retry when the database is busy", acceptance: ["A busy export retries once"] });
  assert.deepEqual(setStory(w.db, LEAD, t.id, { why: "Exports fail at month end.", approach: "Retry in the worker." }), [
    "why",
    "approach",
  ]);
  assert.deepEqual(setStory(w.db, "agent:worker-x", t.id, { approach: "Retry in the queue, so a retry can't double-send." }), ["approach"]);
  assert.deepEqual(setStory(w.db, LEAD, t.id, { why: "Exports fail at month end." }), [], "the same text changes nothing");
  assert.deepEqual(storyOf(w.db, t.id), {
    why: "Exports fail at month end.",
    approach: "Retry in the queue, so a retry can't double-send.",
  });
  setStory(w.db, LEAD, t.id, { why: "" });
  assert.deepEqual(Object.keys(storyOf(w.db, t.id)), ["approach"]);
  assert.deepEqual(
    events("story_changed").map((e) => JSON.parse(e.payload).sections),
    [["why", "approach"], ["approach"], ["why"]],
  );
  assert.throws(() => setStory(w.db, LEAD, t.id, { nonsense: "x" } as never), /no story section "nonsense"/);
});

test("Radar's ids stay out of the story and its notes", () => {
  const t = createTicket(w.db, LEAD, { title: "One" });
  const other = createTicket(w.db, LEAD, { title: "Two" });
  assert.throws(() => setStory(w.db, LEAD, t.id, { context: `Builds on ${other.id}.` }), /Radar's internal ids/);
  assert.throws(() => noteStory(w.db, LEAD, t.id, `Same as ${other.id}`), /Radar's internal ids/);
  assert.throws(() => meetAcceptance(w.db, LEAD, t.id, 1, `see ${other.id}`), /Radar's internal ids/);
  assert.deepEqual(storyOf(w.db, t.id), {});
});

test("markdown with section headings is a story: text before the first is the summary; an unknown heading is refused", () => {
  assert.deepEqual(
    parseStory(
      "Exports retry once.\n\n## Why\nThey fail at month end.\n\n## Root cause\nA lock held across the batch.\n```\n## not a heading\n```",
    ),
    {
      summary: "Exports retry once.",
      why: "They fail at month end.",
      cause: "A lock held across the batch.\n```\n## not a heading\n```",
    },
  );
  assert.throws(() => parseStory("## Background\nx"), /no story section "Background"/);
});

test("acceptance is ticked when it's shown met, with the evidence as a note; the description renders it as requirements", () => {
  const t = createTicket(w.db, LEAD, { title: "Exports retry", acceptance: ["A busy export retries once", "A retry never sends twice"] });
  meetAcceptance(w.db, "agent:worker-x", t.id, 2, "test/export.test.ts: 'a retry sends once' passes");
  assert.deepEqual(
    getTicket(w.db, t.id)?.acceptance.map((a) => a.done),
    [false, true],
  );
  assert.equal(events("acceptance_met").length, 1);
  meetAcceptance(w.db, "agent:worker-x", t.id, 2);
  assert.equal(events("acceptance_met").length, 1, "already met: no second event");
  assert.throws(() => meetAcceptance(w.db, LEAD, t.id, 3), /acceptance items are 1\.\.2/);
  assert.deepEqual(
    notesOf(w.db, t.id).map((n) => [n.by, n.kind, n.text]),
    [["agent:worker-x", "evidence", "Met: A retry never sends twice\n\ntest/export.test.ts: 'a retry sends once' passes"]],
  );
  setStory(w.db, LEAD, t.id, { summary: "Busy exports retry once.", risk: "A retry could double-send: guarded by an idempotency key." });
  assert.equal(
    renderStory(storyOf(w.db, t.id), getTicket(w.db, t.id)?.acceptance ?? []),
    [
      "Busy exports retry once.",
      "## Risk\n\nA retry could double-send: guarded by an idempotency key.",
      "## Requirements\n\n- [ ] A busy export retries once\n- [x] A retry never sends twice",
    ].join("\n\n"),
  );
});

test("radar new --story files a ticket with its story; radar story shows, sets, notes and ticks; a worker reads the story above its brief", async () => {
  const c = ctx();
  const out: string[] = [];
  const write = process.stdout.write;
  process.stdout.write = ((s: string) => out.push(String(s)) > 0) as typeof process.stdout.write;
  try {
    await newCommand.run(
      c as never,
      parse([
        "Exports retry when the database is busy",
        "--brief",
        "Retry the export job once on SQLITE_BUSY.",
        "--accept",
        "A busy export retries once",
        "--story",
        "Exports retry once when the database is busy.\n\n## Why\nMonth-end exports fail.\n\n## Scope\nThe export job only.",
      ]),
    );
    const id = out.join("").trim();
    assert.deepEqual(storyOf(w.db, id), {
      summary: "Exports retry once when the database is busy.",
      why: "Month-end exports fail.",
      scope: "The export job only.",
    });
    out.length = 0;
    await storyCommand.run(c as never, parse([id, "set", "cause", "A", "lock", "held", "across", "the", "batch."]));
    await storyCommand.run(c as never, parse([id, "note", "Reproduced with two concurrent exports."]));
    await storyCommand.run(c as never, parse([id, "met", "1", "--evidence", "the new test passes"]));
    out.length = 0;
    await storyCommand.run(c as never, parse([id]));
    const shown = out.join("");
    assert.match(shown, /## Root cause\n\nA lock held across the batch\./);
    assert.match(shown, /- \[x\] A busy export retries once/);
    assert.match(shown, /Not written yet: context .*approach .*risk .*outcome/);
    assert.match(shown, /## Notes\n\n- .* agent:lead \(note\): Reproduced with two concurrent exports\./);

    const t = getTicket(w.db, id);
    const task = compile({ db: w.db, home: w.home, cfg: w.cfg }, { role: "coder", ticket: t ?? undefined }).sections.find(
      (s) => s.name === "task",
    )?.text;
    assert.match(
      task ?? "",
      /### Story \(the change's description for people outside Radar\)\nExports retry once[\s\S]*#### Root cause[\s\S]*### Brief/,
    );
  } finally {
    process.stdout.write = write;
  }
  await assert.rejects(
    Promise.resolve().then(() => newCommand.run(c as never, parse(["Bad", "--story", "## Background\nx"]))),
    /no story section "Background"/,
  );
});
