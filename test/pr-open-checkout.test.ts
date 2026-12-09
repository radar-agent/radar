// Opening a PR outside a run borrows a checkout for a moment: a lending stream's idle one when General's are busy;
// when none is free, it says who holds them, and the conductor opens it again once one frees.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { event } from "../src/data/db.ts";
import { retryPrOpenings } from "../src/inbox/inbox.ts";
import { leadEvents } from "../src/lead/wake.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { lease, PoolFull, withCheckout } from "../src/pool/pool.ts";
import { addRepo } from "../src/pool/repos.ts";
import { finish } from "../src/tasks/finish.ts";
import { writeDraft } from "../src/tasks/pr-draft.ts";
import { createStream } from "../src/tasks/streams.ts";
import { claim, createTicket } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

/** General has one checkout of the repo, held by a qa ticket; ui has one, idle. The finished ticket worked in
 *  General's checkout and gave it back before the qa ticket took it. */
function busyGeneral(o: { uiLends: boolean }) {
  const r = addRepo(w.pc, { path: w.clone, pool_size: 2 });
  createStream(w.db, "t", 3, "ui", { checkouts: { [r.name]: 1 }, lend: o.uiLends, match: { titles: ["design system"] } });
  createStream(w.db, "t", 3, "qa", { match: { titles: ["qa suite"] } });
  const done = createTicket(w.db, "t", { title: "Show names first", repo: r.name });
  const { epoch } = claim(w.db, "t", done.id, `w-${done.id}`, 60_000);
  lease(w.pc, done.id, { deps: false });
  // Its worker hands back: its checkout goes back to the pool, and it waits in review with its PR not open yet.
  finish({ db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off") }, `agent:worker-${done.id}`, done.id, epoch, "review");
  const qa = createTicket(w.db, "t", { title: "QA suite for the release", repo: r.name });
  claim(w.db, "t", qa.id, `w-${qa.id}`, 60_000);
  assert.equal(lease(w.pc, qa.id, { deps: false }).stream, null, "General's only checkout");
  return { qa, done };
}

test("a PR opened outside a run borrows a lending stream's idle checkout when General's only one is busy", () => {
  const { done } = busyGeneral({ uiLends: true });
  const used = withCheckout(w.pc, done.id, (s) => s.stream);
  assert.equal(used, "ui", "ui lends: its idle checkout opens the PR");
});

test("with nothing free it can use, the message says who holds what, and what's idle but not lent", () => {
  const { qa, done } = busyGeneral({ uiLends: false });
  // ui's checkout exists (a ui ticket ran in it) and is idle.
  const ui = createTicket(w.db, "t", { title: "Design system tokens", repo: "clone" });
  const { epoch } = claim(w.db, "t", ui.id, `w-${ui.id}`, 60_000);
  assert.equal(lease(w.pc, ui.id, { deps: false }).stream, "ui");
  finish({ db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off") }, `agent:worker-${ui.id}`, ui.id, epoch, "review");
  assert.throws(
    () => withCheckout(w.pc, done.id, () => null),
    (e: Error) => {
      assert.ok(e instanceof PoolFull);
      assert.match(e.message, new RegExp(`by ${qa.id} \\(stream qa\\)`), "who holds General's checkout");
      assert.match(e.message, /idle, but their streams don't lend: slot-\d \(stream ui's\)/);
      return true;
    },
  );
});

test("a PR that failed only for a full pool is opened again from its draft, at most every two minutes", () => {
  const t = createTicket(w.db, "t", { title: "Show names first" });
  writeDraft(w.home, t.id, "# Names first\n\nShows the person's name first.");
  event(w.db, "human:me via lead", "pr_create_failed", t.id, { why: "clone: all 1 slots are busy", retry: { draft: false } });
  const opened: string[] = [];
  const open = (_: unknown, id: string) => {
    opened.push(id);
    return "";
  };
  const at = Date.now();
  assert.deepEqual(retryPrOpenings({ db: w.db, home: w.home, actor: "conductor" }, at + 30_000, open), [], "not straight away");
  assert.deepEqual(retryPrOpenings({ db: w.db, home: w.home, actor: "conductor" }, at + 3 * 60_000, open), [t.id]);
  assert.ok(
    leadEvents(w.db, 0).items.some((i) => i.text.includes(t.id) && /opens it by itself once one frees/.test(i.text)),
    "the lead hears there's nothing to do",
  );
  event(w.db, "conductor", "pr_create_failed", t.id, { why: "the forge refused it" });
  assert.deepEqual(
    retryPrOpenings({ db: w.db, home: w.home, actor: "conductor" }, at + 10 * 60_000, open),
    [],
    "another failure isn't retried",
  );
});
