import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { clockTick } from "../src/conductor/clock.ts";
import { situation } from "../src/context/situation.ts";
import { event, openDb } from "../src/data/db.ts";
import { type Harness, NO_USAGE, type RunResult } from "../src/harness/harness.ts";
import { CLAIM_MS, claim } from "../src/ingest/claims.ts";
import { inbound, triage, untriaged } from "../src/ingest/inbound.ts";
import { dropDir, dropsReady, extract, type IngestCtx, ingest, record, takeDrops, unread } from "../src/ingest/ingest.ts";
import { INGEST_INVARIANTS } from "../src/ingest/invariants.ts";
import { captionsToText, dateIn, readText } from "../src/ingest/read.ts";
import { leadEvents } from "../src/lead/wake.ts";
import { DEFAULT_CONFIG } from "../src/lib/config.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { nowMs } from "../src/lib/time.ts";
import { listCommitments, patchCommitment } from "../src/memory/commitments.ts";
import { listEntries } from "../src/memory/journal.ts";
import { listBeliefs } from "../src/memory/notes.ts";
import { getSource, sourceText } from "../src/memory/sources.ts";
import { perform } from "../src/resources/registry.ts";
import { listTickets } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
let c: IngestCtx;
beforeEach(() => {
  w = world();
  c = { db: w.db, home: w.home, cfg: { ...DEFAULT_CONFIG, prWatch: "off" }, log: consoleLogger("off"), actor: "agent:ingester" };
});
afterEach(() => w.cleanup());

const NOTES = `# Pricing sync
Attendees: Sam, Priya, Marco
Priya: The enterprise tier needs a usage cap before we launch.
Sam: I'll draft the cap proposal by Friday.
Marco: Acme said they'd sign if SSO ships this quarter.
We agreed to launch enterprise on January 15, after the cap is in.
Nobody knows yet whether the cap applies to existing customers.`;

test("captions become one line per speaker turn, and dates come out of file names", () => {
  const vtt =
    "WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.000\n<v Priya>The enterprise tier needs a cap.</v>\n\n2\n00:00:03.500 --> 00:00:05.000\n<v Priya>Before launch.</v>\n\n3\n00:00:06.000 --> 00:00:08.000\n<v Sam>I'll draft it.</v>\n";
  assert.equal(captionsToText(vtt), "Priya: The enterprise tier needs a cap. Before launch.\nSam: I'll draft it.");
  const srt = "1\n00:00:01,000 --> 00:00:02,000\nMarco: Acme wants SSO.\n\n2\n00:00:02,500 --> 00:00:04,000\nMarco: This quarter.\n";
  assert.equal(captionsToText(srt), "Marco: Acme wants SSO. This quarter.");
  assert.equal(dateIn("Pricing sync 2026-11-26 Notes by Gemini.md"), "2026-11-26");
  assert.equal(dateIn("standup_20261125.vtt"), "2026-11-25");
  assert.equal(readText(NOTES, "pricing.md").title, "Pricing sync");
});

test("a meeting is stored once, however many times it arrives", () => {
  const a = ingest(c, { text: NOTES, name: "Pricing sync 2026-11-26.md" });
  assert.equal(a.duplicate, false);
  assert.equal(a.source.meta.date, "2026-11-26");
  const b = ingest(c, { text: `${NOTES.replace(/\n/g, "\n\n")}  `, name: "copy.md" });
  assert.equal(b.duplicate, true, "same words, different whitespace");
  assert.equal(b.source.id, a.source.id);
  assert.deepEqual(unread(w.db), [a.source.id]);
});

test("an extraction becomes commitments, decisions and beliefs, each citing a real line; made-up lines are dropped", () => {
  const { source } = ingest(c, { text: NOTES, name: "Pricing sync 2026-11-26.md" });
  const lines = (sourceText(source) as string).split("\n");
  const r = record(c, source, lines, {
    title: "Pricing sync",
    date: "2026-11-26",
    attendees: ["Sam", "Priya", "Marco"],
    summary: "Enterprise pricing: a usage cap first, launch in January.",
    commitments: [
      { owner: "Sam", mine: true, text: "Draft the usage cap proposal", due: "2026-11-27", line: 4 },
      { owner: "Priya", mine: false, text: "Something nobody said", due: null, line: 99 },
    ],
    decisions: [{ title: "Launch enterprise on January 15", why: "after the cap is in", line: 6 }],
    learned: [{ about: "Acme", claim: "Acme will sign if SSO ships this quarter", line: 5 }],
    open_questions: [{ text: "Does the cap apply to existing customers?", line: 7 }],
  });
  assert.deepEqual(
    { c: r.commitments, mine: r.mine, d: r.decisions, l: r.learned, q: r.questions, dropped: r.dropped },
    { c: 1, mine: 1, d: 1, l: 1, q: 1, dropped: 1 },
  );
  const [cm] = listCommitments(w.db, { source: source.id });
  assert.equal(cm?.quote, "Sam: I'll draft the cap proposal by Friday.");
  assert.ok(cm?.due_at);
  assert.match(listEntries(w.db, { type: "decision" })[0]?.context ?? "", new RegExp(`source:${source.id}#L6`));
  const belief = listBeliefs(w.db, { note: "acme" })[0];
  assert.equal(belief?.basis, "reported");
  assert.deepEqual(belief?.evidence, [`source:${source.id}#L5`]);
  const after = getSource(w.db, source.id);
  assert.ok(after?.extracted_at);
  assert.equal(unread(w.db).length, 0);
  assert.match(
    leadEvents(w.db, 0)
      .items.map((i) => i.text)
      .join("\n"),
    /read the meeting “Pricing sync” \(2026-11-26\).*1 commitment\(s\), 1 the person's/,
  );
  assert.match(situation({ db: w.db, home: w.home, cfg: c.cfg }), /Commitments: 1 open, 1 of them the person's/);
});

test("the drop folder takes finished files, moves them (no second copy), and sets aside what it can't read", () => {
  const dir = dropDir(w.home);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "standup 2026-11-25.txt"), NOTES);
  writeFileSync(join(dir, "slides.key"), "not a transcript at all, but long enough to try reading");
  writeFileSync(join(dir, "still-downloading.vtt.crdownload"), "x");
  writeFileSync(join(dir, "just-saved.md"), NOTES.replace("Pricing", "Other"));
  const old = (Date.now() - 60_000) / 1000;
  for (const f of ["standup 2026-11-25.txt", "slides.key", "still-downloading.vtt.crdownload"]) utimesSync(join(dir, f), old, old);
  assert.deepEqual(
    dropsReady(w.home)
      .map((p) => p.split("/").at(-1))
      .sort(),
    ["slides.key", "standup 2026-11-25.txt"],
  );
  const r = takeDrops(c);
  assert.equal(r.stored.length, 1);
  assert.equal(r.failed[0]?.file, "slides.key");
  assert.ok(!existsSync(join(dir, "standup 2026-11-25.txt")), "moved into sources, not copied");
  assert.equal(readdirSync(join(dir, "failed")).length, 1);
  assert.ok(existsSync(join(dir, "just-saved.md")), "a file still being written waits for the next pass");
});

test("the clock announces a commitment due tomorrow once, then again when it's overdue", () => {
  const day = 86_400_000;
  const now = Date.UTC(2026, 10, 27, 15);
  perform({ db: w.db, home: w.home, cfg: c.cfg, log: c.log, actor: "human:me" }, "commitment", "create", {
    input: { text: "Send the cap proposal", owner: "Sam", mine: true, due: "2026-11-28" },
  });
  const [cm] = listCommitments(w.db);
  assert.equal(
    clockTick(w.db, now)
      .map((d) => d.phase)
      .join(),
    "due_soon",
  );
  assert.equal(clockTick(w.db, now + 60_000).length, 0, "announced once");
  assert.equal(
    clockTick(w.db, (cm?.due_at as number) + day + 1)
      .map((d) => d.phase)
      .join(),
    "overdue",
  );
  patchCommitment(w.db, "human:me", cm?.id as string, { status: "done" });
  assert.equal(clockTick(w.db, (cm?.due_at as number) + 3 * day).length, 0, "done ones stay quiet");
  assert.match(
    leadEvents(w.db, 0)
      .items.map((i) => i.text)
      .join("\n"),
    /is due within a day: “you: Send the cap proposal”[\s\S]*is overdue/,
  );
});

// ------------------------------------------------------------------------------- one reader per source
/** A stand-in for the ingester or triager: answers `reply`, after `during` (another reader starting while it reads). */
function reader(reply: unknown, during?: () => void): { h: Harness; runs: () => number } {
  let runs = 0;
  const h = {
    name: "claude",
    available: () => true,
    runHeadless: (): RunResult => {
      runs++;
      during?.();
      return { ok: true, text: JSON.stringify(reply), usage: NO_USAGE, model: null, ms: 1, reply };
    },
    interactiveCommand: () => [],
    streamCommand: () => ({ argv: [], parse: () => null }),
  } as unknown as Harness;
  return { h, runs: () => runs };
}

const READ = {
  title: "Pricing sync",
  commitments: [{ owner: "Sam", mine: true, text: "Draft the usage cap proposal", due: null, line: 4 }],
  decisions: [{ title: "Launch enterprise on January 15", why: "after the cap is in", line: 6 }],
  learned: [{ about: "Acme", claim: "Acme will sign if SSO ships this quarter", line: 5 }],
};

test("two readers on one meeting: one reads it, the other skips it, and nothing is recorded twice", () => {
  const { source } = ingest(c, { text: NOTES, name: "Pricing sync 2026-11-26.md" });
  // The background pass (the conductor's ingest tab) is its own process with its own connection.
  const db2 = openDb(w.home.db);
  try {
    const background = reader(READ);
    let skipped = "";
    const command = reader(READ, () => {
      try {
        extract({ ...c, db: db2, harness: background.h }, source.id);
      } catch (e) {
        skipped = (e as Error).message;
      }
    });
    const r = extract({ ...c, harness: command.h }, source.id);
    assert.equal(r.commitments, 1);
    assert.equal(listCommitments(w.db, { source: source.id }).length, 1, "one commitment, not one per reader");
    assert.equal(listEntries(w.db, { type: "decision" }).length, 1);
    assert.equal(listBeliefs(w.db, { note: "acme" }).length, 1);
    assert.equal(background.runs(), 0, "the second reader never runs the model");
    assert.match(skipped, /being read/);
    assert.equal(leadEvents(w.db, 0).items.filter((i) => /read the meeting/.test(i.text)).length, 1);
    // Unchanged, it's the same source and already read; changed, it's a new one to read.
    assert.equal(ingest(c, { text: NOTES, name: "again.md" }).duplicate, true);
    assert.throws(() => extract({ ...c, harness: reader(READ).h }, source.id), /already read/);
    const changed = ingest(c, { text: `${NOTES}\nSam: Also the SSO estimate.`, name: "Pricing sync v2.md" });
    assert.equal(changed.duplicate, false);
    assert.deepEqual(unread(w.db), [changed.source.id]);
  } finally {
    db2.close();
  }
});

test("two triage passes over the same messages: each message is read once, and its proposal filed once", () => {
  for (const n of [1, 2])
    inbound(c, {
      service: "slack",
      key: `C1:${n}`,
      from: { id: "U9", name: "Dana", person: false },
      where: "#support",
      text: n === 1 ? "The export page times out for every workspace over 10k rows." : "Thanks all, see you Monday.",
      at: Date.UTC(2026, 10, 27, 9, n),
      toRadar: false,
    });
  const found = { items: [{ n: 1, kind: "problem", title: "Export times out over 10k rows", quote: "The export page times out" }] };
  const db2 = openDb(w.home.db);
  try {
    const background = reader(found);
    const command = reader(found, () => {
      try {
        triage({ ...c, db: db2, harness: background.h, actor: "agent:triager" });
      } catch {}
    });
    const r = triage({ ...c, harness: command.h, actor: "agent:triager" });
    assert.equal(r?.proposals.length, 1);
    assert.equal(listTickets(w.db).filter((t) => t.title === "Export times out over 10k rows").length, 1, "one proposal, not one per pass");
    assert.equal(background.runs(), 0, "the second pass finds nothing left to read");
    assert.equal(untriaged(w.db).length, 0);
  } finally {
    db2.close();
  }
});

test("a reader that crashed, or hung past its time, doesn't hold a meeting for good; a live one hides it from the next pass", () => {
  const { source } = ingest(c, { text: NOTES, name: "Pricing sync 2026-11-26.md" });
  const live = { id: "other-pass", pid: process.pid };
  assert.deepEqual(claim(w.db, live, [source.id]), [source.id]);
  assert.deepEqual(unread(w.db), [], "the conductor opens no tab for a meeting being read");
  assert.throws(() => extract({ ...c, harness: reader(READ).h }, source.id), /being read by another pass/);
  // Hung: its claim runs out, and another reader takes it.
  const gone = spawnSync("true").pid as number;
  assert.deepEqual(claim(w.db, { id: "crashed", pid: gone }, [source.id], nowMs() + CLAIM_MS + 1), [source.id]);
  // Crashed: that reader's process is gone, so its claim is free at once.
  assert.deepEqual(unread(w.db), [source.id]);
  const r = extract({ ...c, harness: reader(READ).h }, source.id);
  assert.equal(r.commitments, 1);
  assert.deepEqual(claim(w.db, live, [source.id]), [], "a read meeting isn't claimed again");
});

test("what a meeting says is recorded once, even when two reads both finish", () => {
  const { source } = ingest(c, { text: NOTES, name: "Pricing sync 2026-11-26.md" });
  const lines = (sourceText(source) as string).split("\n");
  record(c, source, lines, READ);
  assert.throws(() => record(c, source, lines, READ), /read by another pass meanwhile/);
  assert.equal(listCommitments(w.db, { source: source.id }).length, 1);
  assert.equal(listEntries(w.db, { type: "decision" }).length, 1);
  assert.deepEqual(
    INGEST_INVARIANTS.flatMap((i) => i.check(w.db, 0)),
    [],
  );
  event(w.db, "agent:ingester", "meeting_read", null, { source: source.id, title: "Pricing sync" });
  assert.match(INGEST_INVARIANTS.flatMap((i) => i.check(w.db, 0))[0]?.what ?? "", new RegExp(`${source.id} was read again`));
});
