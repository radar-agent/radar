// A run that ends cleanly without `radar done` goes to review with its last words as the handoff: a small model on a
// worker machine wrote its `radar done` command in its reply instead of running it (twice), and its report
// was only in its tab.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { finishRun, howTo } from "../src/conductor/worker.ts";
import type { RunEnd } from "../src/conductor/worker-api.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { claim, createTicket, getTicket } from "../src/tasks/tickets.ts";
import { NO_BUDGET, type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());
const log = consoleLogger("t", "off");

function endRun(id: string, lastWords: string): ReturnType<typeof getTicket> {
  const { epoch } = claim(w.db, "conductor", id, `worker-${id}`, w.cfg.leaseMs);
  const end: RunEnd & { quick: boolean } = {
    code: 0,
    why: "",
    harnessError: "",
    stopped: null,
    lastWords,
    steps: [],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 },
    model: null,
    ms: 418_000,
    cwd: null,
    quick: false,
  };
  finishRun({ db: w.db, home: w.home, cfg: { ...w.cfg, budget: NO_BUDGET }, log }, id, epoch, end);
  return getTicket(w.db, id);
}

test("a radar done written in the reply instead of run: to review, with the report it wrote", () => {
  const t = createTicket(w.db, "human:me", { title: "Check open commitments against the board" });
  const said = `Sorted 52 commitments: 7 DONE, 12 STALE.\n\nradar done ${t.id} --handoff "DONE: laptop reinstall (quote: 'reinstalled Tuesday')"`;
  const after = endRun(t.id, said)!;
  assert.equal(after.status, "review");
  assert.equal(after.attempts, 0);
  assert.match(after.handoff, /never reached Radar/);
  assert.match(after.handoff, /Sorted 52 commitments[\s\S]*laptop reinstall/, "its report is kept");
});

test("a clean exit with no radar done in sight: the plain hand-back, and its last words", () => {
  const t = createTicket(w.db, "human:me", { title: "Quiet" });
  const after = endRun(t.id, "I looked at the board and stopped.")!;
  assert.match(after.handoff, /exited without calling `radar done`/);
  assert.match(after.handoff, /What it last said:\nI looked at the board/);
  const t2 = createTicket(w.db, "human:me", { title: "Silent" });
  assert.doesNotMatch(endRun(t2.id, "")!.handoff, /What it last said/);
});

test("the worker is told to run radar done, not write it", () => {
  const t = createTicket(w.db, "human:me", { title: "Research" });
  assert.match(
    howTo(t, "/tmp", false, false, "/d"),
    /Run it with your shell tool, as your last step: writing it in your reply does nothing/,
  );
});
