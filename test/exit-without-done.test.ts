// A run that ends cleanly without `radar done` goes to review with its last words as the handoff, unless its final
// message holds the `radar done` it meant to run, which is applied as if it had run it.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { doneInReply } from "../src/conductor/handback.ts";
import { finishRun, howTo } from "../src/conductor/worker.ts";
import type { RunEnd } from "../src/conductor/worker-api.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { claim, createTicket, eventsOf, getTicket } from "../src/tasks/tickets.ts";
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
    /Run it with your shell tool, as your last step: only running it tells you at once whether Radar took it/,
  );
});

function endSaying(id: string, reply: string): ReturnType<typeof getTicket> {
  const { epoch } = claim(w.db, "conductor", id, `worker-${id}`, w.cfg.leaseMs);
  finishRun({ db: w.db, home: w.home, cfg: { ...w.cfg, budget: NO_BUDGET }, log }, id, epoch, {
    code: 0,
    why: "",
    harnessError: "",
    stopped: null,
    lastWords: reply,
    reply,
    steps: [],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 },
    model: null,
    ms: 418_000,
    cwd: null,
    quick: false,
  });
  return getTicket(w.db, id);
}

test("a radar done in the final message is applied as the run's own, whatever it asks for", () => {
  const t = createTicket(w.db, "human:me", { title: "Summarise the board" });
  const after = endSaying(t.id, `Here is the summary.\n\n\`radar done ${t.id} --status done --handoff "7 done, 12 stale"\``)!;
  assert.equal(after.status, "done");
  assert.equal(after.handoff, "7 done, 12 stale");
  const marks = eventsOf(w.db, t.id).filter((e) => e.kind === "handback_from_reply");
  assert.equal(marks.length, 1);
  assert.equal(JSON.parse(marks[0]!.payload).applied, true);

  // A step-back's page, handed back as a proposal: where the command would put it, with its outcome.
  const s = createTicket(w.db, "human:me", { title: "Step back" });
  const proposed = endSaying(s.id, `radar done ${s.id} --status review --outcome propose --handoff 'Split it in two.'`)!;
  assert.equal(proposed.status, "review");
  assert.equal(proposed.outcome, "propose");
  assert.equal(proposed.handoff, "Split it in two.");
});

test("a radar done in the final message Radar can't apply: parked as before, saying why", () => {
  const t = createTicket(w.db, "human:me", { title: "Summarise" });
  const after = endSaying(t.id, `radar done ${t.id} --handoff "$(cat notes.md)"`)!;
  assert.equal(after.status, "review");
  assert.match(after.handoff, /Radar didn't apply it: it needs a shell to expand/);
  const mark = eventsOf(w.db, t.id).find((e) => e.kind === "handback_from_reply");
  assert.equal(JSON.parse(mark!.payload).applied, false);
});

test("doneInReply reads one radar done for the run's ticket, and nothing else", () => {
  const id = "rd-abc1";
  const one = (reply: string) => {
    const r = doneInReply(reply, id);
    return r && "args" in r
      ? { pos: r.args.pos, handoff: r.args.flags.get("handoff")?.at(-1), status: r.args.flags.get("status")?.at(-1) }
      : r;
  };
  assert.equal(doneInReply("All finished; tests pass.", id), null, "none");
  assert.deepEqual(one(`radar done ${id} --handoff "did it"`), { pos: [id], handoff: "did it", status: undefined });
  assert.deepEqual(
    one(`Run \`radar done ${id} --status done --handoff "x"\` next.`),
    { pos: [id], handoff: "x", status: "done" },
    "inline code",
  );
  assert.deepEqual(
    one(`\`\`\`sh\n/usr/local/bin/radar done ${id} \\\n  --handoff "line one\nline two"\n\`\`\``),
    { pos: [id], handoff: "line one\nline two", status: undefined },
    "a fenced block, a path to radar, a continued line, a handoff over two lines",
  );
  assert.deepEqual(
    one(`radar done ${id} --handoff "x"\n\nTo recap, I ran:\nradar done ${id} --handoff "x"`),
    { pos: [id], handoff: "x", status: undefined },
    "the same command twice is one",
  );
  assert.deepEqual(one(`radar done ${id} --handoff "I tried radar done before; it failed"`), {
    pos: [id],
    handoff: "I tried radar done before; it failed",
    status: undefined,
  });
  const why = (reply: string) => {
    const r = doneInReply(reply, id);
    return r && "why" in r ? r.why : r;
  };
  assert.match(String(why(`radar done ${id} --handoff "a"\nradar done ${id} --handoff "b"`)), /2 `radar done` commands/);
  assert.match(String(why(`radar done rd-other --handoff "a"`)), /for rd-other, not rd-abc1/);
  assert.match(String(why("radar done --handoff a")), /names no ticket/);
  assert.match(String(why(`radar done ${id} --handoff did the thing`)), /words `radar done` doesn't take \(the thing\)/);
  assert.match(String(why(`radar done ${id} --summary "x"`)), /doesn't take --summary/);
  assert.match(String(why(`git commit -qam "fix" && radar done ${id} --handoff "x"`)), /chained before it/);
  assert.match(String(why(`radar done ${id} --handoff "x" && git push`)), /chained to it/);
  assert.match(String(why(`radar done ${id} --handoff "x" > /tmp/out`)), /redirects/);
  assert.match(String(why(`radar done ${id} --handoff "costs $HOME"`)), /expand/);
  assert.match(String(why(`radar done ${id} --handoff "\`date\`"`)), /backticks/);
  assert.match(String(why(`radar done ${id} --handoff "never closed`)), /never closes/);
  assert.deepEqual(
    one(`radar done ${id} --handoff 'costs $5'`),
    { pos: [id], handoff: "costs $5", status: undefined },
    "single quotes keep $",
  );
});
