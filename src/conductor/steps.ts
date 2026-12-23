// The development loop's steps after a worker hands its code back (docs/ARCHITECTURE.md, "The development loop"):
// Radar's checks, the review gate, delivering the change (its PR opened or pushed, or kept to land locally) and landing
// it. Each step acts on a hand-back the way the loop always has and says which way it went, by the outcome the
// workflow node that stands for it ends by. The code runs them in order (runGate); a workflow that runs the ticket's
// loop runs each from its node, with its params (src/flows/nodes/development.ts). Both call these, so there is one
// implementation of every step.

import type { Db } from "../data/db.ts";
import { event } from "../data/db.ts";
import { eventCount } from "../data/queries/conductor.ts";
import { waitingForReviewer } from "../data/queries/review.ts";
import { forgeRepo } from "../forge/hosts.ts";
import { forgeAdapter } from "../forge/registry.ts";
import { forgeFor } from "../forge/router.ts";
import { isSmall } from "../harness/pick.ts";
import type { Logger } from "../lib/log.ts";
import { LandError, type Landed, landTicket } from "../pool/land.ts";
import { PoolFull, withCheckout } from "../pool/pool.ts";
import { findRepo, landedBy, landing, type Repo } from "../pool/repos.ts";
import { pushFastForward } from "../pool/trunk.ts";
import { openTicketPr, PUSH_TIMEOUT_MS } from "../prs/prs.ts";
import {
  type GateResult,
  gate,
  gateLimits,
  gateSet,
  passNote,
  type Reviewers,
  realReviewers,
  reviewerBlocked,
  roundBrief,
  workBase,
} from "../review/gate.ts";
import { finish, type WorkerCtx } from "../tasks/finish.ts";
import { decide, type GraphAt, LOOP_DEFAULTS, type LoopAt, type LoopLimits, type LoopPlace, limitsFor } from "../tasks/loop.ts";
import { isGated, stageOf } from "../tasks/stages.ts";
import { getTicket, patchTicket, runHeld, setStatus, type Ticket } from "../tasks/tickets.ts";
import { checkChange, escalate, movesUp, routeOfRun, specOf } from "./small.ts";

/** Who reviews a worker's change in the gate: the real reviewers; incident replays put their own here. */
export const gateReviewers: {
  make: (c: WorkerCtx, t: Ticket, limits?: LoopLimits<"gate">, starting?: () => void) => Reviewers;
} = { make: realReviewers };

/** Where a workflow node decides, for each of the loop's decisions a step makes (a review's blocked round asks the
 *  checks' rule too). Undefined: today's limits. */
export type StepGraph = (at: LoopAt) => GraphAt | undefined;

/** The ticket and repo a hand-back is of, while its claim is the place's. */
function placed(c: WorkerCtx, p: LoopPlace): { t: Ticket; repo: Repo } | null {
  const t = getTicket(c.db, p.ticket);
  const repo = t?.repo ? findRepo(c.db, t.repo) : null;
  if (!t || !repo || t.status !== "in_progress" || !t.claimed_by || t.claim_epoch !== p.epoch) return null;
  return { t, repo };
}

const actorOf = (p: LoopPlace) => `agent:worker-${p.ticket}`;

/** Hands the ticket on from the place, once: the place is spent, so nothing takes the same hand-back again. */
function handOn(c: WorkerCtx, p: LoopPlace, to: Parameters<typeof finish>[4], o: Parameters<typeof finish>[5]): Ticket | null {
  p.spent = true;
  return finish(c, actorOf(p), p.ticket, p.epoch, to, o);
}

/** Radar's code checks, before any model reads the change (src/conductor/small.ts): the commits are on the ticket's
 *  branch, and a planned change stays inside its plan. A miss goes straight back to the worker; work that moves up
 *  (a small model, MOVE_UP) goes to a stronger model once the rule says so. `lost`: the claim moved on. */
export function checksStep(c: WorkerCtx, p: LoopPlace, graph?: StepGraph): "passed" | "retry" | "move-up" | "lost" {
  const at = placed(c, p);
  if (!at) return "lost";
  const { t, repo } = at;
  const ran = routeOfRun(c.db, p.ticket, p.epoch);
  const small = ran ? isSmall(c.cfg, ran) : false;
  const up = ran ? movesUp(c, p.ticket, ran) : false;
  const problems = checkChange(p.cwd, t, workBase(p.cwd, repo, t), specOf(c.db, p.ticket));
  if (!problems.length) return "passed";
  event(c.db, "radar", "check_failed", p.ticket, { epoch: p.epoch, problems });
  const misses = eventCount(c.db, "check_failed", p.ticket);
  // The rule is asked on every miss, whether or not this ticket can move up, so its observers see each decision.
  const chose = decide(c.db, "checks", p.ticket, { misses }, {}, graph?.("checks"));
  const moved =
    up && ran && chose === "move-up" ? escalate(c.db, p.ticket, ran, `its change failed Radar's checks ${misses} times`, { small }) : "";
  process.stdout.write(
    `\x1b[33m! the change failed Radar's checks: back to the worker\x1b[0m\n${problems.map((x) => `  - ${x}`).join("\n")}\n`,
  );
  handOn(c, p, "todo", {
    handoff: [
      p.handoff,
      `## Not reviewed: the change failed Radar's checks\n${problems.map((x) => `- ${x}`).join("\n")}\nFix these and hand back; nothing was sent to a reviewer.`,
      moved,
    ]
      .filter(Boolean)
      .join("\n\n"),
    handedBack: true,
  });
  return chose === "move-up" ? "move-up" : "retry";
}

/** The review gate (src/review/gate.ts) on the change, with the gate's limits (`graph("gate")`'s params, or the code's).
 *  `pass`: nothing blocking, and the place's handoff carries the pass note for whoever delivers it; `round`: back to the
 *  worker with the findings (or a secret to take out); `step-back`: parked behind a read-only step-back; `unreviewed`:
 *  no reviewer could run, or the head was already reviewed, and the ticket waits in review. */
export function reviewStep(c: WorkerCtx, p: LoopPlace, graph?: StepGraph): "pass" | "round" | "step-back" | "unreviewed" | "lost" {
  const at = placed(c, p);
  if (!at) return "lost";
  const { t, repo } = at;
  const g = graph?.("gate");
  const limits = gateLimits(c.cfg, g);
  // The gate runs synchronously, so the worker's heartbeat timer can't fire while it does: promise the lease past each
  // step before it starts (each reviewer, a replacement for one that failed included, then each verification), however
  // many reviewers fail or findings there are.
  const margin = 5 * 60_000;
  const reviewMs = limits.reviewMinutes * 60_000;
  p.beat(limits.reviewers * reviewMs + margin);
  const real = gateReviewers.make(c, t, limits, () => p.beat(reviewMs + margin));
  const reviewers: Reviewers = {
    review: (o) => {
      p.beat(limits.reviewers * reviewMs + margin);
      return real.review(o);
    },
    verify: (o) => {
      p.beat(limits.verifyMinutes * 60_000 + margin);
      return real.verify(o);
    },
  };
  const ran = routeOfRun(c.db, p.ticket, p.epoch);
  const small = ran ? isSmall(c.cfg, ran) : false;
  const up = ran ? movesUp(c, p.ticket, ran) : false;
  process.stdout.write(
    `\n\x1b[1mReviewing the change\x1b[0m (${limits.reviewers === 2 ? "two models" : `${limits.reviewers} model(s)`} from the code-reviewer's list; every finding verified)…\n`,
  );
  let r: GateResult;
  try {
    r = gate(c, t, repo, p.cwd, reviewers, g ? { graph: g } : {});
  } catch (e) {
    p.log.error("gate.failed", `the review couldn't run: ${(e as Error).message}`);
    handOn(c, p, "review", {
      handoff: `${p.handoff}\n\n## Review: couldn't run (${(e as Error).message.slice(0, 200)}); check the change yourself`,
    });
    return "unreviewed";
  } finally {
    p.beat();
  }
  p.log.info(
    "gate.result",
    `${r.status}${"blocking" in r ? `: ${r.blocking.length} blocking` : ""}${"advisory" in r ? `, ${r.advisory.length} advisory` : ""}`,
  );
  process.stdout.write(
    `${r.status === "pass" ? "\x1b[32m✓ passed\x1b[0m" : r.status === "blocked" ? `\x1b[33m! ${r.blocking.length} blocking: back for round ${r.round}\x1b[0m` : r.status === "stepback" ? "\x1b[31m■ not converging: stepping back\x1b[0m" : r.status === "secret" ? "\x1b[31m✗ a secret in the change: nothing was sent\x1b[0m" : r.status === "unreviewed" ? `\x1b[31m✗ not reviewed: ${r.why}\x1b[0m` : `· ${r.why}`}\n`,
  );
  if (r.status === "pass") {
    p.handoff = `${p.handoff}\n\n${passNote(r)}`;
    return "pass";
  }
  if (r.status === "skipped") {
    handOn(c, p, "review", { handoff: p.handoff });
    return "unreviewed";
  }
  if (r.status === "unreviewed" && r.waits) {
    handOn(c, p, "review", {
      handoff: `${p.handoff}\n\n## Not reviewed yet: no reviewer can run now (${r.why})\nNothing was pushed or landed. Radar queues it again by itself once a reviewer can run, and the change goes through review then.`,
    });
    event(c.db, "radar", "review_waiting", p.ticket, { head: r.head, why: r.why });
    return "unreviewed";
  }
  if (r.status === "unreviewed") {
    handOn(c, p, "review", {
      handoff: `${p.handoff}\n\n## Not reviewed: ${r.why}\nNothing was pushed or landed. Once a code-reviewer can run, \`radar status ${p.ticket} todo\` hands it back through review again; or check the change yourself.`,
    });
    return "unreviewed";
  }
  if (r.status === "blocked") {
    // One blocked review is a small model's last: the round goes to a frontier model (src/conductor/small.ts). Other
    // work that moves up does on its second failure, checks and blocked reviews counted together.
    const failures = eventCount(c.db, "check_failed", p.ticket) + r.round;
    const moveUp = decide(c.db, "checks", p.ticket, { misses: failures }, {}, graph?.("checks")) === "move-up";
    const moved =
      ran && (small || (up && moveUp))
        ? escalate(c.db, p.ticket, ran, `its change was blocked in review (round ${r.round})`, { small })
        : "";
    handOn(c, p, "todo", { handoff: [p.handoff, roundBrief(r, p.ticket), moved].filter(Boolean).join("\n\n"), handedBack: true });
    return "round";
  }
  if (r.status === "secret") {
    handOn(c, p, "todo", {
      handoff: `${p.handoff}\n\n## Review stopped: the secret scan found ${r.hits.join(", ")} in the change. Nothing was sent to any model. Remove it from the commits (rewrite them; don't just delete it in a new commit) and hand back again.`,
      handedBack: true,
    });
    return "round";
  }
  handOn(c, p, "todo", { handoff: `${p.handoff}\n\n## Not converging: ${r.why}. Stepping back in ${r.ticket}.`, handedBack: true });
  // Parked behind the step-back, whose decision queues it again (releaseStepBackTarget). A PR's round its run holds
  // stays with the run: its watch waits for the decision.
  const now = getTicket(c.db, p.ticket);
  const run = graph?.("gate")?.run;
  if (now && !(runHeld(now) && !isGated(stageOf(now))))
    setStatus(c.db, "radar", p.ticket, "backlog", { reason: `waiting on the step-back ${r.ticket}`, ...(run ? { run } : {}) });
  return "step-back";
}

/** What delivering passed work did. `opened`: its PR opened (or the round's push went to it) and the ticket is done;
 *  `local`: it lands locally, and waits in review (`lands`: who lands it); `none`: no PR is opened for it (prOpen off,
 *  or no git host), and it waits in review; `hook`: the repo's pre-push hook refused the push, back to the worker;
 *  `failed`: the PR didn't open, and it waits in review for the person. */
export type Delivered = "opened" | "local" | "none" | "hook" | "failed" | "lost";

/** Delivers work that passed review, while the worker still holds the checkout: opens or pushes its PR, or leaves work
 *  that lands locally for landing. `limits`: open as a draft, and how many hook rounds. */
export function deliverStep(
  c: WorkerCtx,
  p: LoopPlace,
  limits: Partial<LoopLimits<"deliver">> = {},
): { delivered: Delivered; lands?: { by: "lead" | "person"; from: string } } {
  const at = placed(c, p);
  if (!at) return { delivered: "lost" };
  const { t, repo } = at;
  const draft = limits.draft ?? c.cfg.prOpen === "draft";
  // The push runs the repo's pre-push hook (type-checks, tests): promise the lease past its timeout first. A refusal
  // runs the hook again first (`hookRerun` times): a flaky spec costs a minute there instead of a worker's round.
  p.beat(PUSH_TIMEOUT_MS + 5 * 60_000);
  let opened = openAfterGate(c, t, repo, p.cwd, p.log, draft);
  for (let again = 0; again < (limits.hookRerun ?? LOOP_DEFAULTS.deliver.hookRerun) && hookRefused(opened.why); again++) {
    event(c.db, actorOf(p), "push_hook_rerun", p.ticket, { epoch: p.epoch, why: (opened.why ?? "").slice(0, 2000), try: again + 1 });
    p.beat(PUSH_TIMEOUT_MS + 5 * 60_000);
    opened = openAfterGate(c, t, repo, p.cwd, p.log, draft);
  }
  p.beat();
  if (!opened.url && opened.why && hookRound(c, p.ticket, p.epoch, p.handoff, opened.why, repo.name, limits.hookRetries)) {
    p.spent = true;
    return { delivered: "hook" };
  }
  if (opened.url) {
    handOn(c, p, "done", {
      handoff: `${p.handoff}\n\nOpened ${opened.url}${opened.below.length ? ` (on the PRs below it: ${opened.below.join(", ")})` : ""}; Radar follows it from here.`,
    });
    return { delivered: "opened" };
  }
  // Local work that passed is the lead's to land unless the repo or stream says the person's (land_by): nothing in it
  // needs the person, and its trunk's PR is what they review. A ticket someone assigned by hand stays theirs.
  const by = opened.local ? (t.assignee ? { by: "person" as const, from: `assigned to ${t.assignee}` } : landedBy(c.db, repo, t)) : null;
  handOn(c, p, "review", {
    handoff: `${p.handoff}${opened.why ? `\n\n${opened.why.startsWith("none:") ? `No PR: ${opened.why.slice(6)}` : `The PR didn't open: ${opened.why}`}` : ""}`,
  });
  if (opened.local && by) return { delivered: "local", lands: { by: by.by, from: by.from } };
  return { delivered: opened.why && !opened.why.startsWith("none:") ? "failed" : "none" };
}

/** A gated hand-back no runner of the loop settled (none is loaded, or its run couldn't take it): nothing checks,
 *  reviews or delivers it, so it waits in review for the person, saying why, and the lead hears (`loop_unsettled`). */
export function unsettled(c: WorkerCtx, p: LoopPlace, why: string): void {
  if (!placed(c, p)) return;
  const t = handOn(c, p, "review", {
    handoff: `${p.handoff}\n\n## Not checked, reviewed or delivered\n${why}. Nothing was pushed or landed. Once the development loop runs again, queue it (\`radar status ${p.ticket} todo\`) and its worker hands the same change back through it.`,
  });
  // No run took it, so none holds it: it waits for the person.
  if (t && runHeld(t)) setStatus(c.db, "radar", p.ticket, "review", { reason: why });
  event(c.db, "radar", "loop_unsettled", p.ticket, { epoch: p.epoch, why: why.slice(0, 1000) });
}

/** Each conductor pass: a ticket waiting in review because no reviewer could run goes back to its worker once one can,
 *  to hand its unchanged work back through review. */
export function retryWaitingReviews(c: WorkerCtx): string[] {
  const queued: string[] = [];
  for (const id of waitingForReviewer(c.db)) {
    const t = getTicket(c.db, id);
    if (!t || reviewerBlocked(c, t, limitsFor(c.db, id, "gate", gateSet(c.cfg)))) continue;
    patchTicket(
      c.db,
      "radar",
      id,
      {
        status: "todo",
        handoff: appendNote(
          c.db,
          id,
          "## A reviewer can run now\nYour change wasn't reviewed because no reviewer could run. Nothing in it needs to change: hand it back as it is (`radar done`), and it goes through review.",
        ),
      },
      { reason: "a reviewer can run now: its change goes through review" },
    );
    event(c.db, "radar", "review_retry", id, {});
    queued.push(id);
  }
  return queued;
}

/** Local work that passed review, where land_by is the lead's: Radar lands it on its trunk at once, and fast-forwards
 *  the remote's trunk when the repo's trunk_push allows. Work that doesn't apply goes back to its worker to rebase
 *  (`rebase-round`, while the land rule allows); anything else that stops it is the lead's (`stop`). Dependents start
 *  once it's done, so a stack lands in order. */
export function landPassed(c: WorkerCtx, id: string, repo: Repo, from: string, graph?: GraphAt): "landed" | "rebase-round" | "stop" {
  const log = c.log.with({ task: id });
  const toLead = (why: string) => {
    patchTicket(
      c.db,
      "radar",
      id,
      {
        assignee: "lead",
        handoff: appendNote(c.db, id, `Radar couldn't land it: ${why}. The lead lands it (land_by lead, from ${from}).`),
      },
      { reason: `passed review and lands locally; ${why}` },
    );
    event(c.db, "radar", "land_failed", id, { why: why.slice(0, 1000) });
  };
  let landed: Landed;
  try {
    landed = landTicket(c.db, "radar", id);
  } catch (e) {
    const why = (e as Error).message;
    const rounds = eventCount(c.db, "land_conflict", id);
    if (e instanceof LandError && /doesn't apply cleanly/.test(why) && decide(c.db, "land", id, { rounds }, {}, graph) === "rebase-round") {
      const now = getTicket(c.db, id);
      const onto = now?.base ?? repo.base;
      event(c.db, "radar", "land_conflict", id, { onto, why: why.slice(0, 1000), round: rounds + 1 });
      // A ticket its run holds stays with it: the run's next work node asks for the worker.
      patchTicket(
        c.db,
        "radar",
        id,
        {
          ...(now && runHeld(now) ? {} : { status: "todo" as const }),
          handoff: appendNote(
            c.db,
            id,
            `## Rebase onto ${onto}\nYour change passed review but doesn't apply on ${onto}: ${why} Rebase your branch onto ${onto} (git rebase ${onto}), resolve the conflicts keeping both sides' intent, check the tests, and hand back. It's reviewed again, then lands by itself.`,
          ),
        },
        { reason: `passed review but conflicts with ${onto}: a rebase round` },
      );
      log.info("land.conflict", `doesn't apply on ${onto}: back for a rebase (round ${rounds + 1})`);
      return "rebase-round";
    }
    toLead(why);
    return "stop";
  }
  log.info("land.landed", `landed on ${landed.onto}: ${landed.commits.length} commit(s), now ${landed.to.slice(0, 9)}`);
  if (repo.trunk_push === "ask") return "landed";
  try {
    pushFastForward({ ...c, actor: "radar" }, landed.onto, repo.name);
  } catch (e) {
    event(c.db, "radar", "trunk_push_failed", id, { trunk: landed.onto, why: (e as Error).message.slice(0, 1000) });
  }
  return "landed";
}

const appendNote = (db: Db, id: string, note: string) => [getTicket(db, id)?.handoff, note].filter(Boolean).join("\n\n");

/** What forgePush says when the repo's own pre-push hook stopped a push (src/prs/prs.ts). */
const HOOK_REFUSED = /stopped by the repo's pre-push hook/;
const hookRefused = (why: string | undefined): boolean => Boolean(why && HOOK_REFUSED.test(why));

/** The repo's own pre-push hook (its type-checks and tests) refused the push after the review passed: that's the
 *  worker's to fix, like a blocking finding, with everything the hook printed. `retries` times (deliver's hookRetries);
 *  after that it goes to the person like any PR that didn't open. Returns whether the ticket went back to the worker. */
export function hookRound(
  c: WorkerCtx,
  id: string,
  epoch: number,
  handoff: string,
  why: string,
  repo: string,
  retries: number = LOOP_DEFAULTS.deliver.hookRetries,
): boolean {
  if (!HOOK_REFUSED.test(why)) return false;
  const actor = `agent:worker-${id}`;
  const before = eventCount(c.db, "push_hook_failed", id);
  event(c.db, actor, "push_hook_failed", id, { epoch, why: why.slice(0, 4000), round: before + 1 });
  if (before >= retries) return false;
  finish(c, actor, id, epoch, "todo", {
    handoff: `${handoff}\n\n## The repo's pre-push hook refused the push (try ${before + 1} of ${retries})\nThe review passed, but the hook ${repo} runs before every push stopped it. Fix what it reports, commit, and hand back:\n\n${why}`,
    handedBack: true,
  });
  return true;
}

/** Once the review passes, the PR opens (prOpen), from the worker's draft, while the worker still holds the checkout.
 *  A failure leaves the ticket in review for the person, saying why. */
function openAfterGate(
  c: WorkerCtx,
  t: Ticket,
  repo: Repo,
  cwd: string,
  log: Logger,
  draft: boolean,
): { url?: string; below: string[]; why?: string; local?: boolean } {
  const l = landing(c.db, repo, t);
  if (l.land === "local") {
    log.info("pr.skipped", `${t.id} lands locally (${l.from}): no push, no PR; it waits in review for radar land`);
    return {
      below: [],
      local: true,
      why: `none: it lands locally (${l.from}). \`radar land ${t.id}\` puts its commits on ${t.base ?? repo.base}`,
    };
  }
  if (c.cfg.prOpen === "off" || c.cfg.prPowers === "none") return { below: [] };
  // A repo with no git host Radar opens pull requests on (no remote, a plain git server, one whose adapter doesn't
  // follow PRs): its work waits on its branch, quietly. That's a setup, not a failure.
  const host = c.slugOf ? (c.slugOf(repo) ? { kind: "github" as const } : null) : forgeRepo(repo, c.cfg);
  if (!host || !forgeAdapter(host.kind).follows) {
    log.info("pr.skipped", `${t.id}: ${repo.name}'s remote isn't on a git host Radar opens pull requests on; the branch waits`);
    return {
      below: [],
      why: `none: ${repo.name}'s remote isn't on a git host Radar opens pull requests on (GitHub, or a connected Forgejo or Gitea: radar forge list). Its work is on ${t.branch}`,
    };
  }
  try {
    const actor = `agent:worker-${t.id}`;
    const pc = { db: c.db, home: c.home, log, actor, budget: c.cfg.budget };
    const r = openTicketPr(
      {
        db: c.db,
        cfg: c.cfg,
        gh: c.gh ?? forgeFor(c),
        home: c.home,
        ...(c.slugOf ? { slugOf: c.slugOf } : {}),
        checkout: (tid, fn) => withCheckout(pc, tid, (s) => fn(s.path)),
      },
      actor,
      { ticket: t, repo, cwd, draft },
    );
    log.info(
      "pr.opened",
      `${r.created ? "opened" : "already open:"} ${r.url}${r.below.length ? ` (stacked on ${r.below.join(", ")})` : ""}`,
    );
    process.stdout.write(`\x1b[32m→ ${r.url}\x1b[0m\n`);
    return { url: r.url, below: r.below };
  } catch (e) {
    // Only the pool was full (a PR below it needed a checkout): the conductor opens it from the draft once one frees
    // (retryPrOpenings), as it does for `radar pr create --from-draft`.
    const retry = e instanceof PoolFull ? { draft } : undefined;
    const why = `${(e as Error).message.slice(0, 4000)}${retry ? ". Radar opens it by itself once a checkout frees" : ""}`;
    log.warn("pr.open_failed", why);
    event(c.db, `agent:worker-${t.id}`, "pr_create_failed", t.id, { why, ...(retry ? { retry } : {}) });
    return { below: [], why };
  }
}
