// Opening a PR outside a run borrows a checkout for a moment, only to push a branch that isn't pushed yet: a lending
// stream's idle one when General's are busy; when none is free, it says who holds them, and it goes first for the next
// one that frees (the conductor opens it again then, and starts no new work in it meanwhile).
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { tick } from "../src/conductor/conductor.ts";
import { event } from "../src/data/db.ts";
import { openingsAwaitingCheckout, retryPrOpenings } from "../src/inbox/inbox.ts";
import { leadEvents } from "../src/lead/wake.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { lease, PoolFull, withCheckout } from "../src/pool/pool.ts";
import { addRepo } from "../src/pool/repos.ts";
import { createPr } from "../src/prs/prs.ts";
import { finish } from "../src/tasks/finish.ts";
import { writeDraft } from "../src/tasks/pr-draft.ts";
import { createStream } from "../src/tasks/streams.ts";
import { claim, createTicket, getTicket } from "../src/tasks/tickets.ts";
import { FakeGitHub } from "./fakes.ts";
import { g, type World, world } from "./helpers.ts";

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

/** A ticket waiting in review with its work on a branch of the clone; `pushed`: already on the remote. */
function handedBack(o: { pushed: boolean }) {
  const repo = addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const t = createTicket(w.db, "t", { title: "Fix the typo on the login page", repo: repo.name });
  w.db.prepare("UPDATE tickets SET branch = 'radar/fix-typo', status = 'review' WHERE id = ?").run(t.id);
  g(w.clone, "checkout", "-q", "-b", "radar/fix-typo");
  writeFileSync(join(w.clone, "login.txt"), "Log in\n");
  g(w.clone, "add", ".");
  g(w.clone, "commit", "-qm", "Fix the typo on the login page");
  if (o.pushed) g(w.clone, "push", "-q", "origin", "radar/fix-typo");
  g(w.clone, "checkout", "-q", "main");
  // The repo's pre-push hook, shared by its checkouts: it refuses a push from the clone's own working tree.
  writeFileSync(
    join(w.clone, ".git", "hooks", "pre-push"),
    `#!/bin/sh\nif [ "$(pwd -P)" = "${w.clone}" ]; then echo 'the clone is not a checkout to push from' >&2; exit 1; fi\n`,
    { mode: 0o755 },
  );
  return { repo, ticket: getTicket(w.db, t.id) as NonNullable<ReturnType<typeof getTicket>> };
}

test("opening the PR of a branch that's already pushed needs no checkout: it reads the clone and goes to the git host", () => {
  const { repo, ticket } = handedBack({ pushed: true });
  const gh = new FakeGitHub();
  const c = { db: w.db, home: w.home, cfg: { ...w.cfg, prPowers: "push-reply" as const }, gh, slugOf: () => "acme/app" };
  const borrowed: string[] = [];
  const r = createPr(c, "human:me via lead", {
    ticket,
    repo,
    cwd: w.clone,
    pushFrom: () => {
      borrowed.push(ticket.id);
      throw new PoolFull("clone: every checkout is busy");
    },
    title: "Fix the typo on the login page",
    body: "One word.",
    draft: false,
  });
  assert.equal(r.created, true);
  assert.deepEqual(borrowed, [], "no checkout asked for, and no push (the clone's hook never ran)");
  assert.deepEqual(
    gh.created.map((x) => (x as { head: string }).head),
    ["radar/fix-typo"],
  );
});

test("a branch not pushed yet is pushed from a borrowed checkout, never the clone's", () => {
  const { repo, ticket } = handedBack({ pushed: false });
  const gh = new FakeGitHub();
  const c = { db: w.db, home: w.home, cfg: { ...w.cfg, prPowers: "push-reply" as const }, gh, slugOf: () => "acme/app" };
  assert.throws(
    () =>
      createPr(c, "human:me via lead", {
        ticket,
        repo,
        cwd: w.clone,
        pushFrom: () => {
          throw new PoolFull("clone: every checkout is busy");
        },
        title: "Fix the typo on the login page",
        body: "One word.",
        draft: false,
      }),
    PoolFull,
  );
  assert.equal(gh.created.length, 0);
  const r = createPr(c, "human:me via lead", {
    ticket,
    repo,
    cwd: w.clone,
    pushFrom: (fn) => withCheckout(w.pc, ticket.id, (s) => fn(s.path)),
    title: "Fix the typo on the login page",
    body: "One word.",
    draft: false,
  });
  assert.equal(r.created, true);
  assert.equal(g(w.upstream, "rev-parse", "radar/fix-typo"), g(w.clone, "rev-parse", "radar/fix-typo"), "pushed");
});

test("a PR waiting for a checkout goes first: new work leaves the free one to it, and it's opened as soon as one frees", async () => {
  const { ticket } = handedBack({ pushed: false });
  writeDraft(w.home, ticket.id, "# Fix the typo\n\nOne word.");
  const queued = createTicket(w.db, "t", { title: "Rewrite the billing export", repo: "clone" });
  const busy = createTicket(w.db, "t", { title: "Long migration", repo: "clone" });
  claim(w.db, "t", busy.id, `w-${busy.id}`, 60_000);
  lease(w.pc, busy.id, { deps: false });
  // Its opening failed while the only checkout was busy.
  const failedAt = Date.now();
  event(w.db, "human:me via lead", "pr_create_failed", ticket.id, { why: "clone: all 1 slots are busy", retry: { draft: false } });
  const opened: string[] = [];
  const open = (_: unknown, id: string) => {
    opened.push(id);
    return "";
  };
  const c = { db: w.db, home: w.home, actor: "conductor" };
  assert.deepEqual(retryPrOpenings(c, failedAt + 20_000, open), [], "no checkout free: it waits");
  // The checkout frees.
  const { epoch } = { epoch: getTicket(w.db, busy.id)?.claim_epoch as number };
  finish({ db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off") }, `agent:worker-${busy.id}`, busy.id, epoch, "review");
  assert.deepEqual(openingsAwaitingCheckout(c, failedAt + 20_000), [{ ticket: ticket.id, repo: "clone", groups: [null] }]);
  assert.deepEqual(retryPrOpenings(c, failedAt + 20_000, open), [ticket.id], "opened again at once, not in two minutes");
  // While it opens, new work leaves the checkout to it.
  event(w.db, "conductor", "pr_opening", ticket.id, { draft: false });
  const launcher = { start: async () => ({ tabId: "t", paneId: "p" }), close: async () => {} };
  const r = await tick({
    db: w.db,
    home: w.home,
    cfg: w.cfg,
    log: consoleLogger("t", "off"),
    launcher,
    workCommand: (id, e) => `radar work ${id} --epoch ${e}`,
  });
  assert.deepEqual(r.started, []);
  assert.ok(r.waiting.includes(queued.id), "the queued ticket waits for the next checkout");
});
