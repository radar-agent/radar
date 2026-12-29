// Invariants: rules about Radar's own processes, checked against the event log. Each one is a mistake Radar has made
// (the incident is named), written as something that must never be true of the log, so the same class of mistake is
// caught wherever it comes from: by the incident replays in evals/scenarios, by the tests, and live against your own
// database (`radar eval invariants`, and the conductor once an hour).
//
// An invariant reads only the event log and the tables' current state. It never trusts the code that wrote the
// events: "a round counts when a worker runs it" is checked by finding the run, not by asking the follower.

import { INVARIANT_RULES, type Invariant, type InvariantSettings, type Violation } from "../audit/invariant.ts";
import { type Db, event } from "../data/db.ts";
import * as q from "../data/queries/invariants.ts";
import { openPanes } from "../data/queries/panes.ts";
import { closedPrKeys } from "../data/queries/prs.ts";
import { releasesOf } from "../data/queries/tickets.ts";
import * as cursors from "../data/tables/cursors.ts";
import * as jobRuns from "../data/tables/job-runs.ts";
import * as prs from "../data/tables/prs.ts";
import * as workers from "../data/tables/workers.ts";
import { isAgentDown, isModelLimit, isUsageLimit, resetTime } from "../harness/down.ts";
import { modelOfRoute, QUICK_CRASH_MS, scopeText } from "../harness/holds.ts";
import { ADAPTERS } from "../harness/registry.ts";
import { isScriptRoute } from "../harness/routes.ts";
import { CLEAN_OUTCOMES, dueAt, OVERDUE_SLACK_MS } from "../herdr/panes.ts";
import { DEFAULT_CONFIG } from "../lib/config.ts";
import { local, nowMs } from "../lib/time.ts";
import { findRepo, landing } from "../pool/repos.ts";
import { unshipped } from "../pool/ship.ts";
import { leftovers } from "../prs/closeout.ts";
import { ROUND_BUDGET } from "../prs/stepback.ts";
import { REPEAT_MS, STARVED_MS, streamStates, workReason } from "../tasks/drive.ts";
import { STAGE } from "../tasks/stages.ts";
import { GENERAL, getStream, listStreams, streamOf } from "../tasks/streams.ts";
import { canQueue, getTicket, isLead, quickFailuresOnly, readyTickets, stepBackTarget, waitsOnStepBack } from "../tasks/tickets.ts";

/** The harnesses whose every model call reaches the ledger, request by request (their TelemetrySpec says `complete`):
 *  their runs' rows add up to their usage totals (usage-complete). */
const ledgerHarnesses = () => ADAPTERS.filter((a) => a.telemetry.complete && a.telemetry.grain === "request").map((a) => a.name);

export type { Invariant, InvariantSettings, Violation };

const DEFAULT_SETTINGS: InvariantSettings = { tabGraceMs: DEFAULT_CONFIG.tabGraceMs, failedTabGraceMs: DEFAULT_CONFIG.failedTabGraceMs };

type Ev = { seq: number; at: number; actor: string; kind: string; ticket: string | null; p: Record<string, unknown> };
const events = (db: Db, kinds: string[], since = 0): Ev[] => q.eventsOfKinds(db, kinds, since);
/** The account a hold, or the worker of a claim, counts against (src/harness/routes.ts); with none named, Claude's. */
const normal = (a: unknown) =>
  a == null || a === "claude" ? "claude/subscription" : a === "pi" ? "pi/default" : String(a).replace(":", "/");
const holdAccount = (h: Ev) => normal(h.p.account);
/** The model a hold is on, when it's that model's own (workers_held's `model`); null for a connection's hold. */
const holdModel = (h: Ev) => (typeof h.p.model === "string" && h.p.model ? h.p.model : null);
const holdScope = (h: Ev) => scopeText({ account: holdAccount(h), model: holdModel(h) });
/** Whether a claim counts for a hold on `model` (any claim on the connection, for a connection's hold). */
const onModel = (s: { route: string | null }, model: string | null) => !model || modelOfRoute(s.route) === model;
/** Whether an agent exit was a run that ended well: it shows the agent works, however short it was. */
const wentWell = (x: { code?: number; why?: string }) => x.code === 0 && !isAgentDown(String(x.why ?? ""));
const v = (invariant: string, e: { at: number; seq: number }, what: string): Violation => ({ invariant, at: e.at, seq: e.seq, what });

/** Where a PR's step-back count starts over: its last step-back, or the decision on it, or its cancelling. */
function resets(db: Db, pr: string): number[] {
  const backs = q.stepbackSeqs(db, pr);
  const decided = q.stepbackDecidedSeqs(db, pr);
  return [...backs, ...decided].sort((a, b) => a - b);
}

export const INVARIANTS: Invariant[] = [
  {
    id: "round-is-a-run",
    says: "A PR round is recorded only when a worker's run of the PR's ticket ended (a hand-back or a failure), never when the follower queued or refreshed one.",
    incident: "2026-11-27: refreshes of rounds no worker had run counted as rounds",
    check(db, since) {
      return events(db, ["pr_round"], since).flatMap((e) => {
        const run = q.lastReleaseBetween(db, e.ticket, e.seq, e.seq - 5);
        if (!run) return [v(this.id, e, `${e.p.pr} round ${e.p.round} was recorded with no run of ${e.ticket} ending just before it`)];
        if ((run.payload as { agentDown?: boolean }).agentDown)
          return [v(this.id, e, `${e.p.pr} round ${e.p.round} counted a run where the agent never started (agent down)`)];
        return [];
      });
    },
  },
  {
    id: "stepback-needs-runs",
    says: "A PR steps back only after rounds the follower ran since its last step-back or the decision on it (or its cancelling): at least one, and the full budget when the reason is the budget. Rounds queued by hand are the lead's or the person's call and don't count.",
    incident:
      "2026-11-27: #103, #104, #105, #106 and #107 stepped back with no worker having run a round; duplicates filed minutes after decisions. 2026-12-01: #101 stepped back on three hand-queued rounds, and again 32s after the lead cancelled it",
    check(db, since) {
      return events(db, ["pr_stepback"], since).flatMap((e) => {
        const pr = String(e.p.pr);
        const from =
          resets(db, pr)
            .filter((s) => s < e.seq)
            .at(-1) ?? 0;
        // A hand round: marked `hand`, else the last queuing before it names who (`by`).
        const ran = q.followerRoundsBetween(db, pr, from, e.seq);
        const need = /rounds without converging/.test(String(e.p.why)) ? ROUND_BUDGET : 1;
        return ran < need ? [v(this.id, e, `${pr} stepped back (${e.p.why}) after ${ran} round(s) that ran; needs ${need}`)] : [];
      });
    },
  },
  {
    id: "stepback-not-waiting-on-people",
    says: "A PR never steps back for rounds from before it last waited only on people's re-review or on the merge queue (pr_waiting): a step-back needs rounds the follower ran since then, the full budget when the reason is the budget.",
    incident:
      "2026-12: PRs whose every fix was in, waiting only on a reviewer who hadn't looked again, stepped back as not converging once a merge conflict came in",
    check(db, since) {
      return events(db, ["pr_stepback"], since).flatMap((e) => {
        const pr = String(e.p.pr);
        const waited = q
          .waitingSeqs(db, pr)
          .filter((s) => s < e.seq)
          .at(-1);
        if (waited === undefined) return [];
        const ran = q.followerRoundsBetween(db, pr, waited, e.seq);
        const need = /rounds without converging/.test(String(e.p.why)) ? ROUND_BUDGET : 1;
        return ran < need
          ? [v(this.id, e, `${pr} stepped back (${e.p.why}) with ${ran} round(s) run since it waited only on people; needs ${need}`)]
          : [];
      });
    },
  },
  {
    id: "one-stepback-at-a-time",
    says: "A PR has at most one step-back open (waiting, running or in review).",
    incident: "2026-11-27: duplicate step-backs on the same PR",
    check(db) {
      const rows = q.duplicateOpenStepbacks(db);
      return rows.map((r) =>
        v(this.id, { at: r.at, seq: 0 }, `${r.n} step-backs open for ${(/"pr:([^"]+)"/.exec(r.labels) ?? [])[1] ?? r.labels}: ${r.ids}`),
      );
    },
  },
  {
    id: "agent-down-costs-nothing",
    says: "A worker that died because the agent itself was down (a usage limit, a lost login), however long it had run, costs its ticket no attempt and never parks it.",
    incident: "2026-11-27: a 5-hour limit spent three attempts on each of five tickets and parked them",
    check(db, since) {
      return events(db, ["released"], since).flatMap((e) => {
        const err = String(e.p.error ?? "");
        if (!err || e.p.agentDown || !isAgentDown(err)) return [];
        return [
          v(
            this.id,
            e,
            `${e.ticket} was charged attempt ${e.p.attempts}${e.p.parked ? " and parked" : ""} for the agent being down: ${err.slice(0, 120)}`,
          ),
        ];
      });
    },
  },
  {
    id: "quick-deaths-never-park",
    says: "A ticket is never parked when every failed attempt behind its count was a quick death (dead within seconds, nothing spent): that's the agent or its connection failing, which a hold waits out.",
    incident: "2026-12-05: a fallback connection out of usage, in words nothing knew, died in 4s three times and parked the ticket",
    check(db, since) {
      return events(db, ["released"], since).flatMap((e) => {
        if (!e.p.parked || !e.ticket || !quickFailuresOnly(releasesOf(db, e.ticket, e.seq, 20))) return [];
        return [
          v(
            this.id,
            e,
            `${e.ticket} was parked after ${e.p.attempts} attempts that were all quick deaths: ${String(e.p.error).slice(0, 120)}`,
          ),
        ];
      });
    },
  },
  {
    id: "hold-means-no-starts",
    says: "While workers are held (the agent is failing), the conductor starts none on what's held (the connection, or the one model held for its own limit), unless the hold was ended (radar resume, or a limit check that went through for it).",
    incident: "2026-11-27: each hold's end started three workers into the same limit",
    check(db, since) {
      return events(db, ["workers_held"], since).flatMap((h) => {
        const until = Number(h.p.until);
        const model = holdModel(h);
        const resumed = q.firstHoldEnd(db, holdAccount(h), h.seq, model) ?? Number.MAX_SAFE_INTEGER;
        // Only starts on what's held: other routes keep working through it.
        const starts = q.claimsDuringHold(db, h.seq, resumed, until, holdAccount(h)).filter((s) => onModel(s, model));
        return starts.map((s) =>
          v(this.id, s, `${s.ticket} started during a hold that ran until ${local(until)} (${String(h.p.why).slice(0, 80)})`),
        );
      });
    },
  },
  {
    id: "one-probe-after-hold",
    says: "When a hold ends, one worker goes first on what was held; no more start there until it has got going (lasted past the quick-crash window) or its run has ended.",
    incident:
      "2026-11-27: three workers started at every hold's end, and all three died the same way; 2026-12-14: two starts whose checkout failed before an agent launched read as two probes on a connection they never named",
    check(db, since) {
      return events(db, ["workers_held"], since).flatMap((h) => {
        const until = Number(h.p.until);
        const model = holdModel(h);
        const nextHold = q.firstHoldChange(db, holdAccount(h), h.seq, model) ?? Number.MAX_SAFE_INTEGER;
        const starts = q.claimsAfterHold(db, until, nextHold, holdAccount(h)).filter((s) => onModel(s, model));
        // Each probe in turn: one that died (its run failed or stopped within the window) hands the turn to the next
        // start; one that lasted past the window, or ended well, showed the agent is back, and the rest may start.
        const out: Violation[] = [];
        let i = 0;
        while (i < starts.length) {
          const probe = starts[i] as q.Start;
          const end = q.runEnd(db, probe.ticket, probe.epoch, probe.seq);
          const going = probe.at + QUICK_CRASH_MS;
          const well = end?.kind === "agent_exit" && wentWell(JSON.parse(end.payload) as { code?: number; why?: string });
          const ended = end && end.at < going && !well ? end : null;
          const closes = end && end.at < going ? end.seq : Number.MAX_SAFE_INTEGER;
          const together = starts.slice(i + 1).filter((s) => s.seq < closes && s.at < going);
          if (together.length)
            out.push(
              v(
                this.id,
                together[0] as q.Start,
                `${together.length + 1} workers started together when the hold on ${holdScope(h)} ended at ${local(until)}: ${[probe, ...together].map((s) => s.ticket).join(", ")}`,
              ),
            );
          if (!ended) break;
          i = starts.findIndex((s) => s.seq > ended.seq);
          if (i < 0) break;
        }
        return out;
      });
    },
  },
  {
    id: "hold-lasts-until-reset",
    says: "A usage-limit hold lasts until the limit actually resets: no worker started after it ends dies of the same limit.",
    incident: "2026-11-27: a 5-hour limit read as a ten-minute crash; reset times read in the wrong zone offset",
    check(db, since) {
      return events(db, ["workers_held"], since).flatMap((h) => {
        if (!isUsageLimit(String(h.p.why))) return [];
        // An hourly probe before the stated reset is by design (one-probe-after-hold covers it), not a hold cut short;
        // so is a probe into a limit that states no reset (a spend cap), which holds longer each time it's met again.
        if (Number(h.p.resets) > Number(h.p.until)) return [];
        if (resetTime(String(h.p.why), h.at) === null) return [];
        const until = Number(h.p.until);
        const model = holdModel(h);
        // A model's hold is met again only on that model; a connection's, by a limit that isn't one model's own.
        const next = q.exitsAfter(db, until, h.seq, holdAccount(h)).find((x) => {
          const p = JSON.parse(x.payload) as { why?: string; route?: string };
          return model ? modelOfRoute(p.route) === model : !isModelLimit(p.why);
        });
        if (!next) return [];
        const why = String((JSON.parse(next.payload) as { why?: string }).why ?? "");
        if (!isUsageLimit(why)) return [];
        const real = resetTime(why, next.at);
        return [
          v(
            this.id,
            next,
            `the hold ended at ${local(until)} but ${next.ticket ?? "a one-shot run"} still hit the limit${real ? ` (it says it resets ${local(real)})` : ""}: ${why.slice(0, 100)}`,
          ),
        ];
      });
    },
  },
  {
    id: "model-limit-holds-the-model",
    says: "A usage limit that is one model's own (the harness says to switch to another model) holds that model on its connection, never the whole connection: the connection's other models keep working.",
    incident:
      "2026-12-15: one model on a plan with several ran out of usage, and the hold stopped every model on that connection, though the others still worked",
    check(db, since) {
      return events(db, ["workers_held"], since).flatMap((h) =>
        !holdModel(h) && isModelLimit(String(h.p.why ?? ""))
          ? [v(this.id, h, `all of ${holdAccount(h)} was held for one model's own limit: ${String(h.p.why).slice(0, 100)}`)]
          : [],
      );
    },
  },
  {
    id: "one-runner-per-branch",
    says: "No two tickets work the same branch at the same time.",
    incident: "2026-11-27: #102's shepherd round was runnable while another ticket worked its branch",
    check(db, since) {
      const evs = events(db, ["claimed", "released"], since);
      const branch = new Map<string, string | null>();
      const branchOf = (id: string) => {
        if (!branch.has(id)) branch.set(id, q.ticketBranchKey(db, id) ?? null);
        return branch.get(id) ?? null;
      };
      const running = new Map<string, string>(); // branch -> ticket
      const out: Violation[] = [];
      for (const e of evs) {
        const b = e.ticket ? branchOf(e.ticket) : null;
        if (!b || !e.ticket) continue;
        if (e.kind === "claimed") {
          const other = running.get(b);
          if (other && other !== e.ticket)
            out.push(v(this.id, e, `${e.ticket} started on ${b.split(":")[1]} while ${other} was working it`));
          running.set(b, e.ticket);
        } else if (running.get(b) === e.ticket) running.delete(b);
      }
      return out;
    },
  },
  {
    id: "no-checkout-freed-under-a-running-agent",
    says: "A running ticket's checkout goes back to the pool only once its agent has stopped: someone else handing the ticket back asks its worker to stop, and the worker frees the checkout.",
    incident:
      "2026-11-30: the lead set a running ticket to todo mid-run; its checkout was freed while the agent wrote on, and the next ticket found it dirty and broke it",
    check(db, since) {
      // A release by anyone but the run itself (or the reaper, whose run is already dead), followed by that same
      // run's agent exiting: the checkout was freed while the agent still ran in it.
      return events(db, ["slot_released"], since).flatMap((e) => {
        if (!e.ticket || e.p.borrowed || e.actor === `agent:worker-${e.ticket}` || e.actor === "conductor") return [];
        const next = q.nextExitOrClaim(db, e.ticket, e.seq);
        if (next?.kind !== "agent_exit" || next.at - e.at < 5_000) return [];
        return [
          v(
            this.id,
            e,
            `${e.ticket}'s checkout (${e.p.slot}) was freed by ${e.actor} while its agent ran on for ${Math.round((next.at - e.at) / 1000)}s`,
          ),
        ];
      });
    },
  },
  {
    id: "local-stays-local",
    says: "Work that lands locally (land: local on the ticket, its epic, its stream or the repo) is never pushed and never gets a PR.",
    incident: "2026-11-28: #110 opened for a design-system change the lead had said lands on the local trunk",
    check(db, since) {
      return events(db, ["pr_created", "pushed"], since).flatMap((e) => {
        const t = e.ticket ? getTicket(db, e.ticket) : null;
        const repo = t?.repo ? findRepo(db, t.repo) : null;
        if (!t || !repo) return [];
        const l = landing(db, repo, t);
        if (l.land !== "local") return [];
        return [
          v(
            this.id,
            e,
            `${t.id} ${e.kind === "pushed" ? `was pushed (${e.p.branch})` : `opened ${e.p.pr}`} though it lands locally (${l.from})`,
          ),
        ];
      });
    },
  },
  {
    id: "landing-is-local-work",
    says: "Radar's own landing step (after a passed review) runs only on work that lands locally: never on a PR's rounds, whose work is the PR's.",
    incident: "2026-12-14: PR rounds on the PR's own branch were reported to the lead as local work Radar couldn't land",
    check(db, since) {
      return events(db, ["landed", "land_conflict", "land_failed"], since).flatMap((e) => {
        // Relabelled since (radar patch ticket --land): how it lands now isn't how it landed then.
        if (e.actor !== "radar" || !e.ticket || q.landChangedAfter(db, e.ticket, e.seq)) return [];
        const t = getTicket(db, e.ticket);
        const repo = t?.repo ? findRepo(db, t.repo) : null;
        if (!t || !repo) return [];
        const l = landing(db, repo, t);
        return l.land === "local"
          ? []
          : [v(this.id, e, `Radar tried to land ${t.id} (${e.kind}), which lands as a pull request (${l.from})`)];
      });
    },
  },
  {
    id: "done-is-shipped",
    says: "A ticket goes done only once its work shipped: no ticket that went done strands commits of its own that were never landed (local work) or put in a pull request (PR work), unless whoever closed it said why.",
    incident:
      "2026-12: accepting already-done and propose proposals closed finished code as done; local work had a special case, PR work none, so its PRs never opened",
    check(db, since) {
      return events(db, ["status", "released"], since).flatMap((e) => {
        if (e.p.to !== "done" || !e.ticket || e.p.merged || (typeof e.p.unshipped === "string" && e.p.unshipped.trim())) return [];
        const t = getTicket(db, e.ticket);
        if (t?.status !== "done") return [];
        const left = unshipped(db, t);
        if (!left) return [];
        const where = left.land === "local" ? `not on ${left.onto} (it lands locally)` : "in no pull request (it goes out as one)";
        return [v(this.id, e, `${t.id} went done with ${left.commits.length} commit(s) of its own on ${left.branch} ${where}`)];
      });
    },
  },
  {
    id: "stepback-decided-releases",
    says: "A review step-back that's closed (accepted, rejected, done or cancelled) puts the ticket it parked back on the queue.",
    incident: "2026-12: a ticket parked behind its review step-back stayed in backlog after the step-back was decided",
    check(db, since) {
      return events(db, ["status"], since).flatMap((e) => {
        if ((e.p.to !== "done" && e.p.to !== "cancelled") || !e.ticket) return [];
        const s = getTicket(db, e.ticket);
        const target = s ? stepBackTarget(s) : null;
        const t = target ? getTicket(db, target) : null;
        if (!s || (s.status !== "done" && s.status !== "cancelled") || !t || !waitsOnStepBack(t, s.id)) return [];
        return [v(this.id, e, `${s.id} was ${s.status}, but ${t.id} still waits in backlog on it`)];
      });
    },
  },
  {
    id: "decided-stepback-closes",
    says: "A step-back the lead decided (accepted or rejected) closes: it never goes back on the queue, where its read-only role could only propose again.",
    incident: "2026-12-08: a PR's step-back accepted with a revised brief went back to todo on the stepback role, and bounced four rounds",
    check(db, since) {
      const requeued = events(db, ["status"], since).filter((e) => e.p.to === "todo" && e.ticket);
      return events(db, ["proposal_decided"], since).flatMap((d) => {
        if (!d.ticket || getTicket(db, d.ticket)?.stage !== STAGE.stepback) return [];
        const back = requeued.find((e) => e.ticket === d.ticket && e.seq > d.seq);
        return back ? [v(this.id, back, `${d.ticket} is a step-back the lead decided, and it went back on the queue`)] : [];
      });
    },
  },
  {
    id: "pass-needs-a-reviewer",
    says: "The review gate passes a change only when at least one reviewer reviewed it.",
    incident: "2026-12-08: the only code-reviewer left returned unusable JSON, and the gate passed the change with no reviewer; it landed",
    check(db, since) {
      return events(db, ["gate"], since).flatMap((e) =>
        e.p.status === "pass" && Array.isArray(e.p.reviewers) && e.p.reviewers.length === 0
          ? [v(this.id, e, `${e.ticket} passed review at ${String(e.p.head ?? "").slice(0, 10)} with no reviewer`)]
          : [],
      );
    },
  },
  {
    id: "stream-reserve-respected",
    says: "A checkout a workstream reserves is leased only by that stream's tickets, or lent while the stream lends.",
    incident: "2026-12-01: the plan's guard for workstreams (docs/plans/insights.md), after lanes let long tickets hold the my-app pool",
    check(db, since) {
      return events(db, ["slot_leased"], since).flatMap((e) => {
        const group = (e.p.group ?? null) as string | null;
        const stream = (e.p.stream ?? null) as string | null;
        if (group === null || group === stream) return [];
        const owner = getStream(db, group);
        if (!owner || owner.lend) return []; // gone since, or it lends
        return [
          v(
            this.id,
            e,
            `${e.ticket} (${stream ? `stream ${stream}` : "General"}) leased ${e.p.slot}, reserved for stream ${group}, which doesn't lend`,
          ),
        ];
      });
    },
  },
  {
    id: "usage-complete",
    says: "Every run with tokens, on a harness whose telemetry reaches every model call (its adapter says `complete`: Claude Code, Codex and pi), has its requests in the ledger, adding up to at least 99% of the run's total.",
    incident:
      "2026-12-01: the ledger's guard (docs/plans/insights.md); a recorded run with a subagent showed the stream undercounting, so the ledger reads the transcript. 2026-12-10: a researcher's web searches made model calls no transcript shows (a quarter of one run's tokens), so the ledger joins each harness's own telemetry",
    check(db, since) {
      const kept = ledgerHarnesses();
      if (!kept.length) return [];
      const rows = q.usageVsLedger(db, kept, since);
      return rows.flatMap((u) =>
        u.total > 0 && u.ledger < u.total * 0.99
          ? [
              v(
                this.id,
                u,
                `${u.ticket ?? "a one-shot"} (${u.role}, session ${u.session.slice(0, 8)}): the ledger has ${u.ledger} of the run's ${u.total} tokens`,
              ),
            ]
          : [],
      );
    },
  },
  {
    id: "person-fixes-asked",
    says: "A problem only the person can fix is in their inbox while it lasts: a connection held because it lost its login, and a machine ruled out for a repo with nowhere else to run its work (its setup failing for ticket after ticket). One ask each, not one per try.",
    incident:
      "2026-12-11: Claude Code lost its login overnight and was started about forty times in five hours, each start raising a keychain prompt nobody could answer; after a reboot Docker was down and 45 runs failed setup in 13 minutes. Neither reached the person's inbox",
    check(db, since) {
      const out: Violation[] = [];
      for (const e of events(db, ["workers_held"], since))
        if (e.p.kind === "login" && e.p.account && !q.askedWithRef(db, `connection-login:${e.p.account}`, e.at, 60_000))
          out.push(v(this.id, e, `${e.p.account} was held for a lost login with no ask in the person's inbox`));
      for (const e of events(db, ["setup_failed"], since))
        if (e.p.stops === true && !q.askedWithRef(db, `machine-setup:${e.p.machine}|${e.p.repo}`, e.at, 60_000))
          out.push(v(this.id, e, `${e.p.machine} was ruled out for ${e.p.repo} with no ask in the person's inbox`));
      return out;
    },
  },
  {
    id: "usage-attributed",
    says: "Every run reaches the usage ledger, on every harness: per day and harness, the ledger holds at least 99% of the tokens the runs' `usage` rows report (by their own requests, or a summary row). Rows tagged as Radar's own session belong to a session `radar lead` noted, and every switch of the lead's configuration is followed by a note of the session it started.",
    incident:
      "2026-12-04: Grok, pi and Codex work never reached the ledger Insights reads (only Claude Code's did), and the lead's two switches to Grok left no note, so its sessions there were counted nowhere: Radar looked like most of the spend",
    check(db, since) {
      const out: Violation[] = [];
      for (const d of q.usageVsLedgerByDay(db, since))
        if (d.usage > 0 && d.ledger < d.usage * 0.99)
          out.push(
            v(
              this.id,
              { at: d.at, seq: 0 },
              `${d.day} on ${d.harness}: the ledger has ${d.ledger} of ${d.usage} tokens its ${d.runs} run(s) reported`,
            ),
          );
      for (const r of q.leadRowsWithoutNote(db, since))
        out.push(
          v(
            this.id,
            { at: r.at, seq: 0 },
            `${r.tokens} tokens are tagged as Radar's own session (${String(r.session).slice(0, 8)}), which no lead-session note names`,
          ),
        );
      for (const e of events(db, ["lead_switched"], since)) {
        const to = String(e.p.to ?? "");
        const noted = q.leadNotesBetween(db, e.at, e.at + 10 * 60_000).some((note) => {
          try {
            const n = JSON.parse(note) as { route?: string | null; harness?: string };
            return n.route === to || (!n.route && n.harness === to.split("/")[0]);
          } catch {
            return false;
          }
        });
        if (!noted) out.push(v(this.id, e, `the lead switched to ${to} and no lead-session note of the session it started followed`));
      }
      return out;
    },
  },
  {
    id: "handback-keeps-claim",
    says: "A run whose agent handed back keeps its claim through the hand-back (the review gate, the push): it is never reaped for an expired lease.",
    incident: "2026-12-01: a ticket was reaped mid-gate after a long coder run, twice; the local worker's gate never renewed its lease",
    check(db, since) {
      const handed = new Set(events(db, ["handback_pending"], 0).map((e) => `${e.ticket}#${e.p.epoch}`));
      return events(db, ["released"], since).flatMap((e) =>
        e.actor === "conductor" && /lease expired/.test(String(e.p.error ?? "")) && handed.has(`${e.ticket}#${e.p.epoch}`)
          ? [v(this.id, e, `${e.ticket} (claim ${e.p.epoch}) was reaped for an expired lease after its agent had handed back`)]
          : [],
      );
    },
  },
  {
    id: "only-lead-queues",
    says: "Only the lead, the person and Radar itself put work on the queue; what other agents file is a proposal in the backlog.",
    incident: "2026-11-30: over a weekend, workers filed 327 follow-ups straight onto the queue, most of the spend",
    check(db, since) {
      return events(db, ["created", "status", "worker_wanted"], since).flatMap((e) => {
        const queued = e.kind === "worker_wanted" || (e.kind === "created" ? e.p.status === "todo" : e.p.to === "todo");
        return queued && !canQueue(e.actor) ? [v(this.id, e, `${e.actor} put ${e.ticket} on the queue`)] : [];
      });
    },
  },
  {
    id: "answered-ask-runs",
    says: "A ticket whose worker stopped to ask goes back on the queue once its last ask is answered or withdrawn: it never waits in review on answers that are already in.",
    incident: "2026-12-02: a ticket's two asks were answered and it sat in review for over three hours, until the lead noticed",
    check(db, since) {
      const WAIT = 15 * 60_000;
      return events(db, ["answered", "ask_withdrawn"], since).flatMap((e) => {
        if (!e.ticket) return [];
        if (q.asksOpenAt(db, e.ticket, e.at)) return [];
        // Where the ticket stood: handed back to review by its worker's ask (the ask, then the release, in one command).
        const last = q.lastMoveBefore(db, e.ticket, e.seq);
        if (!last || (JSON.parse(last.payload) as { to?: string }).to !== "review") return [];
        if (!q.askedBetween(db, e.ticket, last.actor, last.seq - 5, last.seq - 1)) return [];
        const next = q.nextMoveAfter(db, e.ticket, e.seq);
        const waited = (next?.at ?? nowMs()) - e.at;
        return waited > WAIT
          ? [
              v(
                this.id,
                e,
                `${e.ticket} waited in review ${Math.round(waited / 60_000)} min after its last ask was ${e.kind === "answered" ? "answered" : "withdrawn"}${next ? "" : " (and still does)"}`,
              ),
            ]
          : [];
      });
    },
  },
  {
    id: "autonomy-respected",
    says: "No stream starts work above its autonomy: below level 2 (queue), a ticket the lead queued starts only once the person said yes to its batch (level 1), and never at level 0 (off). The level is the stream's own, else the default, never above the ceiling, as autonomy_set events left it.",
    incident: "2026-12-03: the driving plan's guard (docs/plans/driving.md): what each level allows is held by code, not the lead's prompt",
    check(db, since) {
      const sets = events(db, ["autonomy_set"]);
      // The value of a field (level, max) for a stream at a seq: its own latest change, else the default's (stream null).
      const at = (field: string, stream: string | null, seq: number, fallback: number) => {
        const of = (s: string | null) => sets.filter((e) => e.seq < seq && e.p.field === field && (e.p.stream ?? null) === s).at(-1);
        const e = (stream ? of(stream) : undefined) ?? of(null);
        return e ? Number(e.p.to) : fallback;
      };
      if (!sets.length) return [];
      return events(db, ["claimed"], since).flatMap((e) => {
        if (e.actor !== "conductor" || !e.ticket) return [];
        const t = getTicket(db, e.ticket);
        if (!t) return [];
        const stream = streamOf(db, t).stream;
        const level = Math.min(at("level", stream, e.seq, 2), at("max", stream, e.seq, 3));
        if (level >= 2) return [];
        const queued = q.lastQueuedBefore(db, e.ticket, e.seq);
        if (!queued || !isLead(queued.actor)) return [];
        const yes = q.personApprovedBetween(db, e.ticket, queued.seq, e.seq);
        if (level === 1 && yes) return [];
        return [
          v(
            this.id,
            e,
            `${e.ticket} (${stream ? `stream ${stream}` : "General"}, autonomy ${level}) started though the lead queued it${level === 1 ? " and the person hadn't said yes" : ""}`,
          ),
        ];
      });
    },
  },
  {
    id: "held-stream-starts-nothing",
    says: "No new work in a held stream (General included) starts: between a stream's stream_held and its stream_resumed, the conductor claims none of its tickets, except follow-through on an open PR (its own round or review, or a step-back labelled with it) when the hold isn't --all.",
    incident:
      "2026-12-03: a stream's work waited on a gate ticket parked in backlog for three days; holds became a state of the stream (docs/plans/driving.md). 2026-12-05: General's work kept starting after the person said only three streams' work should run. 2026-12-07: a held stream's open PRs sat with conflicts for two days, their rounds stopped by a hold meant for new work",
    check(db, since) {
      const holds = events(db, ["stream_held", "stream_resumed"]);
      if (!holds.length) return [];
      return events(db, ["claimed"], since).flatMap((e) => {
        if (e.actor !== "conductor" || !e.ticket) return [];
        const t = getTicket(db, e.ticket);
        if (!t) return [];
        const stream = streamOf(db, t).stream ?? GENERAL;
        const last = holds.filter((h) => h.seq < e.seq && h.p.name === stream).at(-1);
        const label = stream === GENERAL ? "General" : `stream ${stream}`;
        if (last?.kind !== "stream_held") return [];
        const pr =
          prs.find(db, { ticket: t.id })?.key ?? (t.stage === STAGE.stepback ? t.labels.find((l) => l.startsWith("pr:")) : undefined);
        if (pr && last.p.all !== true) return [];
        return [
          v(
            this.id,
            e,
            `${e.ticket} started in ${label} while it was held${last.p.all ? " (everything)" : ""} (${String(last.p.why ?? "").slice(0, 80)})`,
          ),
        ];
      });
    },
  },
  {
    id: "epic-never-starts",
    says: "An epic is a container, never work: no worker claims a ticket whose type is epic.",
    incident: "2026-12-05: the lead filed an epic with no status; it sat in todo, and the conductor started a worker on it",
    check(db, since) {
      return events(db, ["claimed"], since).flatMap((e) =>
        e.ticket && getTicket(db, e.ticket)?.type === "epic" ? [v(this.id, e, `${e.ticket} is an epic, and a worker claimed it`)] : [],
      );
    },
  },
  {
    id: "starved-is-reported",
    says: "A stream that isn't held, has a reason to be working (workers it reserves, or a milestone; an on-demand stream has none), has open work that isn't all waiting on the person, and has had nothing of its own ready or running for its window is reported (a stream_starved event) within a tick of the window, or of the 30 minutes since its last report.",
    incident:
      "2026-12-03: three workers sat free all day while the catalog and ui streams had nothing going; nothing reported it, and the lead's news was all PR rounds",
    check(db) {
      const now = nowMs();
      const streams = listStreams(db).filter((s) => s.held_since === null && workReason(s) !== null);
      if (!streams.length) return [];
      const ready = new Set(readyTickets(db, now).map((t) => t.id));
      const rows = q.openOrRecentTickets(db, now - 2 * 86_400_000).map((r) => ({ ...r, s: streamOf(db, r).stream }));
      const born = q.firstEventAt(db) ?? now;
      const onPerson = new Set(
        streamStates(db, DEFAULT_CONFIG, now)
          .states.filter((st) => st.onPerson)
          .map((st) => st.name),
      );
      return streams.flatMap((s) => {
        if (onPerson.has(s.name)) return [];
        const mine = rows.filter((r) => r.s === s.name);
        if (mine.some((r) => r.status === "in_progress" || ready.has(r.id))) return [];
        const ids = mine.map((r) => r.id);
        const last = ids.length ? (q.lastEventAtFor(db, ids) ?? 0) : 0;
        const life = q.lastStreamChangeAt(db, s.name) ?? s.created_at;
        const idle = Math.max(last, life, born);
        const reports = q.lastStarvedReport(db, s.name);
        if (reports && reports.at >= idle) return [];
        const due = Math.max(idle + STARVED_MS, (reports?.at ?? 0) + REPEAT_MS) + 2 * 60_000;
        return now > due
          ? [v(this.id, { at: due, seq: 0 }, `stream ${s.name} has had nothing ready or running since ${local(idle)}, and no one was told`)]
          : [];
      });
    },
  },
  {
    id: "autonomy-ceiling-is-the-persons",
    says: "No agent raises a ceiling or a pinned level: an autonomy ceiling or pin changes only by the person, and the lead may lower a pinned level, never raise it.",
    incident:
      "2026-12-03: the driving plan's guard (docs/plans/driving.md): the ceiling is the person's, so no agent, and no prompt-injected brief, can raise it",
    check(db, since) {
      // The lead is an agent here however its command is recorded (`human:<you> via lead` too).
      const agent = (actor: string) => actor.startsWith("agent:") || isLead(actor);
      const set = events(db, ["autonomy_set"], since).flatMap((e) => {
        if (!agent(e.actor)) return [];
        const where = e.p.stream ? `stream ${e.p.stream}` : "General (the default)";
        if (e.p.field === "max" || e.p.field === "pinned")
          return [v(this.id, e, `${e.actor} changed ${where}'s ${e.p.field === "max" ? "ceiling" : "pin"} from ${e.p.from} to ${e.p.to}`)];
        if (e.p.field === "level" && e.p.pinned && Number(e.p.to) > Number(e.p.from))
          return [v(this.id, e, `${e.actor} raised ${where}'s pinned level from ${e.p.from} to ${e.p.to}`)];
        return [];
      });
      const config = events(db, ["config_updated"], since).flatMap((e) => {
        if (!agent(e.actor)) return [];
        const changes = (e.p.changes ?? {}) as Record<string, unknown>;
        return ["autonomyMax", "autonomyPinned"]
          .filter((k) => k in changes)
          .map((k) => v(this.id, e, `${e.actor} changed ${k} in the config`));
      });
      return [...set, ...config];
    },
  },
  {
    id: "lead-returns-after-reset",
    says: "A lead that moved to a fallback because its connection (or its model there) was down goes back once that is shown usable again (a limit check went through, `radar resume`, or a run on it that started after the stop got going): ten minutes later it isn't still on the fallback, unless it hit the limit again or the person ended the conversation.",
    incident:
      "2026-12-04: the lead fell back to another harness at a usage limit and stayed there for over half an hour after the limit reset, until the person restarted it by hand",
    check(db, since) {
      const now = nowMs();
      const routeOf = (note: string | null) => {
        try {
          return (JSON.parse(note ?? "{}") as { route?: string | null }).route ?? null;
        } catch {
          return null;
        }
      };
      // What the lead ran on, and when that changed: each session's start (a row may not name its route) and
      // each switch (which names where it went).
      const sessions = [
        ...jobRuns.list(db, { job: "lead-session" }).map((r) => ({ at: r.at, route: routeOf(r.note) })),
        ...events(db, ["lead_switched"], 0).map((x) => ({ at: x.at, route: typeof x.p.to === "string" ? x.p.to : null })),
      ].sort((a, b) => a.at - b.at || Number(a.route === null) - Number(b.route === null));
      const ended = jobRuns.list(db, { job: "lead" }).map((r) => r.at);
      // A stop counts by its deadline, not its own time: a limit can lift days after the stop (a weekly one), so stops
      // are read from a week before `since`, and only a deadline after `since` is reported.
      const downs = events(db, ["agent_exit"], Math.max(0, since - 8 * 86_400_000)).filter(
        (e) => e.p.lead === true && isAgentDown(String(e.p.why ?? "")),
      );
      return downs.flatMap((e) => {
        const acct = normal(e.p.account);
        // A model's own limit is shown over only on that model; a lift that names another model shows nothing.
        const model = isModelLimit(String(e.p.why ?? "")) ? modelOfRoute(e.p.route) : null;
        // A run shows it only if it started after the stop and got going: one that began before says nothing about after.
        const proof = q
          .usableAgainAfter(db, acct, e.seq)
          .find((x) =>
            x.kind === "agent_exit"
              ? x.p.lead !== true &&
                x.p.quick !== true &&
                !isAgentDown(String(x.p.why ?? "")) &&
                x.at - (Number(x.p.ms) || 0) > e.at &&
                (!model || modelOfRoute(x.p.route) === model)
              : x.kind !== "limit_lifted" || !x.p.model || x.p.model === model,
          );
        if (!proof) return [];
        const deadline = proof.at + 10 * 60_000;
        if (now < deadline || deadline < since) return [];
        // It went back and hit the limit again: that stop is checked on its own.
        if (downs.some((d) => d.seq > e.seq && d.at <= deadline && normal(d.p.account) === acct)) return [];
        const cur = sessions.filter((s) => s.at <= deadline).at(-1);
        if (!cur?.route || cur.at < e.at) return []; // it didn't move to a fallback
        if (ended.some((t) => t >= cur.at && t <= deadline)) return []; // the person ended the conversation
        if (cur.route.split("/").slice(0, 2).join("/") === acct && (!model || modelOfRoute(cur.route) === model)) return [];
        return [
          v(
            this.id,
            { at: deadline, seq: proof.seq },
            `the lead was still on ${cur.route} at ${local(deadline)}, ten minutes after ${acct} was shown usable again (${proof.kind === "agent_exit" ? "a run on it got going" : proof.kind} at ${local(proof.at)})`,
          ),
        ];
      });
    },
  },
  {
    id: "pane-has-live-owner",
    says: "Every Herdr pane Radar opened closes soon after its owner ended (a run, a job, a worker machine's viewer): none stays open past its grace (tabGraceMs after a clean hand-back, failedTabGraceMs after a failure) by more than a few minutes of retries.",
    incident:
      "2026-12-04: panes piled up in the workspace: a close Herdr didn't answer was marked done anyway, a pane whose command never started had no row, a failed job's pane stayed until radar stop, and a test opened panes in the person's real Herdr",
    check(db, since, s = DEFAULT_SETTINGS) {
      const now = nowMs();
      const recorded = openPanes(db).flatMap((p) => {
        const due = dueAt(p, s, now);
        if (due === null || now <= due + OVERDUE_SLACK_MS || due + OVERDUE_SLACK_MS < since) return [];
        const owner = p.ticket ? `${p.ticket}#${p.epoch}` : (p.job ?? "?");
        const late = Math.round((now - due) / 60_000);
        return [
          v(
            this.id,
            { at: due + OVERDUE_SLACK_MS, seq: 0 },
            `${p.kind} pane ${p.pane_id} (${owner}) is still open ${late} min past its grace${p.close_error ? ` (last close: ${p.close_error.slice(0, 80)})` : ""}`,
          ),
        ];
      });
      // Runs without a recorded pane: their row says whether their pane was closed.
      const legacy = q.legacyOpenTabs(db).flatMap((w) => {
        const clean = (CLEAN_OUTCOMES as readonly string[]).includes(w.outcome ?? "");
        const due = w.ended_at + (clean ? s.tabGraceMs : s.failedTabGraceMs);
        if (now <= due + OVERDUE_SLACK_MS || due + OVERDUE_SLACK_MS < since) return [];
        return [
          v(
            this.id,
            { at: due + OVERDUE_SLACK_MS, seq: 0 },
            `${w.ticket}#${w.epoch}'s pane is still marked open ${Math.round((now - due) / 60_000)} min past its grace`,
          ),
        ];
      });
      return [...recorded, ...legacy];
    },
  },
  {
    id: "released-run-ends",
    says: "A run ends with its claim: once a claim is released (by its worker, the reaper, radar stop, or anyone else), the run's row is ended, so its pane is closed and nothing counts it as running.",
    incident:
      "2026-12-04: radar stop released every running ticket without ending its run, leaving rows that read as running and panes no sweep would close",
    check(db, since) {
      return q
        .releasedRunsOpen(db, since)
        .map((e) => v(this.id, e, `${e.ticket} (claim ${e.epoch}) was released by ${e.actor} but its run was never ended`));
    },
  },
  {
    id: "asked-checkout-returns",
    says: "A checkout kept by a run that stopped to ask goes back to the pool once that run's agent has gone (it exited, or its pane closed), or passes to the ticket's next run: it never stays leased to a ticket nothing runs in.",
    incident:
      "2026-12-15: three of a repo's four checkouts stayed leased for hours, one for two days, to tickets whose runs had stopped to ask: an answer or a move before the agent exited skipped the release at its exit, a pane closed under its agent skipped it altogether, and the repo ran one ticket at a time",
    check(db, since) {
      // After its agent's exit the release is immediate; with no exit seen (its pane was closed under it), the
      // conductor's sweep frees it within the hour a kept run may count as present (KEPT_MAX_MS), plus a few ticks.
      const AFTER_EXIT = 10 * 60_000;
      const NO_EXIT = 70 * 60_000;
      const out: Violation[] = [];
      const by = new Map<string, Ev[]>();
      for (const e of events(db, ["claimed", "slot_leased", "slot_released", "outcome", "agent_exit"], since))
        if (e.ticket) by.set(e.ticket, [...(by.get(e.ticket) ?? []), e]);
      for (const [ticket, evs] of by) {
        let leased = false;
        let asked: Ev | null = null;
        let exited: Ev | null = null;
        const settle = (at: number) => {
          if (!asked) return;
          const due = exited ? exited.at + AFTER_EXIT : asked.at + NO_EXIT;
          if (at > due)
            out.push(
              v(
                this.id,
                asked,
                `${ticket} kept its checkout ${Math.round((at - (exited ?? asked).at) / 60_000)} min after its run stopped to ask${exited ? " and its agent exited" : ""}`,
              ),
            );
          asked = null;
          exited = null;
        };
        for (const e of evs) {
          if (e.kind === "slot_leased") leased = true;
          else if (e.kind === "slot_released" && !e.p.borrowed) {
            settle(e.at);
            leased = false;
          } else if (e.kind === "claimed") settle(e.at);
          else if (e.kind === "outcome" && e.p.outcome === "asked" && leased) asked = e;
          else if (e.kind === "agent_exit" && asked && !exited) exited = e;
        }
        settle(nowMs());
      }
      return out;
    },
  },
  {
    id: "ready-once-per-head",
    says: "A PR is announced settled (ready to merge, or waiting for a review) at most once for the same head commit and state: mergeability being worked out again, or a check re-run, is no news.",
    incident:
      "2026-12-05: every push to a base re-announced all its approved PRs as ready to merge, because GitHub resets their mergeability to UNKNOWN",
    check(db, since) {
      return q
        .settledRepeats(db, since)
        .map((e) => v(this.id, e, `${e.pr} was announced settled again on the same head (${e.head.slice(0, 10)}) with nothing new`));
    },
  },
  {
    id: "ask-not-repeated",
    says: "A ticket never has two open asks with the same question: asking again while the first waits returns the first.",
    incident: "2026-12-05: a PR's ticket filed the same 'close it?' ask twice while the first was still open",
    check(db, since) {
      return q
        .repeatedAsks(db, since)
        .map((a) => v(this.id, { at: a.at, seq: 0 }, `${a.id} on ${a.ticket} repeats ${a.first}, which was still open`));
    },
  },
  {
    id: "round-guidance-reaches-a-model",
    says: "A PR's round guidance (a hand-written round brief, or text written into a round's brief) is used only by a round a model ran and handed back without an error: never by a script role's round, a run that failed, or none.",
    incident:
      "2026-12-15: the lead's round brief went to a script role's rebase round, and the next read rewrote the brief before any model saw it",
    check(db, since) {
      const out: Violation[] = [];
      const released = new Map<string, Ev>();
      for (const e of events(db, ["released"], since)) released.set(`${e.ticket}#${e.p.epoch}`, e);
      for (const e of events(db, ["pr_guidance_used"], since)) {
        const run = String(e.p.run ?? "");
        const [ticket, epoch] = [run.slice(0, run.lastIndexOf("#")), Number(run.slice(run.lastIndexOf("#") + 1))];
        const route = workers.find(db, { ticket, epoch })?.route ?? null;
        const r = released.get(run);
        if (route && isScriptRoute(route)) out.push(v(this.id, e, `${e.p.pr}'s guidance was used by ${run}, a script role's round`));
        else if (r && (r.p.error || !["review", "done"].includes(String(r.p.handed ?? r.p.to))))
          out.push(
            v(this.id, e, `${e.p.pr}'s guidance was used by ${run}, which didn't hand back (${String(r.p.error ?? r.p.to).slice(0, 120)})`),
          );
      }
      return out;
    },
  },
  {
    id: "already-done-not-rerun",
    says: "A finding a PR round found already done is never handed to another round the follower queues (a new commit or a new comment is a new finding), unless the lead rejected that round's case; and no follower round is queued on a merged PR.",
    incident:
      "2026-12-05: a round said its PR's fix was already on main, and the follower queued round after round on the check still failing on the same commit",
    check(db, since) {
      const out: Violation[] = [];
      const done = new Map<string, Set<string>>();
      const merged = new Set<string>();
      for (const e of events(db, ["pr_already_done", "proposal_decided", "pr_round_queued", "pr_closed"], 0)) {
        const pr = String(e.p.pr ?? "");
        if (e.kind === "pr_already_done") {
          const s = done.get(pr) ?? new Set<string>();
          for (const i of (e.p.items as string[] | undefined) ?? []) s.add(i);
          done.set(pr, s);
        } else if (e.kind === "proposal_decided" && e.p.accepted === false && e.p.outcome === "already-done" && e.ticket) {
          const key = prs.find(db, { ticket: e.ticket })?.key;
          if (key) done.delete(key);
        } else if (e.kind === "pr_closed" && e.p.state === "MERGED") merged.add(pr);
        else if (e.kind === "pr_round_queued" && !e.p.by && e.seq > 0 && e.at >= since) {
          if (merged.has(pr)) out.push(v(this.id, e, `a round was queued on ${pr} after it merged`));
          const again = ((e.p.items as string[] | undefined) ?? []).filter((i) => done.get(pr)?.has(i));
          if (again.length) out.push(v(this.id, e, `${pr}'s round re-handed ${again.join(", ")}, which a round found already done`));
        }
      }
      return out;
    },
  },
  {
    id: "round-waits-for-answer",
    says: "The follower queues no round on a PR whose ticket's worker stopped to ask, until the question is answered or withdrawn.",
    incident: "2026-12-22: a round was queued over the last round's open question, ended blocked, and the answer then restarted nothing",
    check(db, since) {
      const asking = new Map<string, Set<string>>();
      return events(db, ["outcome", "answered", "ask_withdrawn", "pr_round_queued"], 0).flatMap((e) => {
        const ticket = e.ticket ?? "";
        const ask = String(e.p.ask ?? "");
        if (e.kind === "outcome" && e.p.outcome === "asked") asking.set(ticket, (asking.get(ticket) ?? new Set()).add(ask));
        else if (e.kind === "answered" || e.kind === "ask_withdrawn") asking.get(ticket)?.delete(ask);
        else if (e.kind === "pr_round_queued" && !e.p.by && e.at >= since && asking.get(ticket)?.size)
          return [v(this.id, e, `a round was queued on ${e.p.pr} while ${ticket} waited on ${[...(asking.get(ticket) ?? [])].join(", ")}`)];
        return [];
      });
    },
  },
  {
    id: "merged-pr-leaves-nothing-open",
    says: "A merged or closed PR leaves nothing open behind it: no ticket tied to it (its own, its step-backs and reviews, tickets on its branch) waits in backlog, todo or review, and no ask about it is open. Follow-ups (related to, or discovered from, its ticket) and tickets handed to the lead because the PR was gone before they started are left out; a run in progress finishes first.",
    incident: "2026-12-06: a merged PR's shepherd ticket sat in backlog for two days, with no pr_closed ever recorded",
    check(db, since) {
      return closedPrKeys(db).flatMap((key) => {
        const row = prs.get(db, key);
        if (!row || row.updated_at < since) return [];
        const left = leftovers(db, row);
        const at = { at: row.updated_at, seq: 0 };
        const was = row.state.toLowerCase();
        return [
          ...left.tickets
            .filter((t) => !(t.status === "in_progress" && t.claimed_by))
            .map((t) => v(this.id, at, `${key} was ${was} but ${t.id} (${t.stage ?? "its own work"}) is still ${t.status}`)),
          ...left.asks.map((a) => v(this.id, at, `${key} was ${was} but the ask ${a} about it is still open`)),
        ];
      });
    },
  },
];

/** Radar's own invariants, then each loaded module's. */
export const allInvariants = (): Invariant[] => [...INVARIANTS, ...INVARIANT_RULES.list()];

/** Every violation since `since` (epoch ms), oldest first. A module's invariants hold from when the module came into
 *  this database (`moduleArrived`): what it checks for wasn't recorded before, so earlier events can't break them. */
export function checkInvariants(db: Db, since = 0, only?: string[], settings: InvariantSettings = DEFAULT_SETTINGS): Violation[] {
  const s = { tabGraceMs: settings.tabGraceMs, failedTabGraceMs: settings.failedTabGraceMs };
  const arrived = new Map<string, number>();
  const from = (module: string | null) => {
    if (!module) return since;
    if (!arrived.has(module)) arrived.set(module, q.moduleArrived(db, module) ?? 0);
    return Math.max(since, arrived.get(module) ?? 0);
  };
  return [...INVARIANTS.map((item) => ({ module: null, item })), ...INVARIANT_RULES.owned()]
    .filter(({ item }) => !only?.length || only.includes(item.id))
    .flatMap(({ module, item }) => item.check(db, from(module), s))
    .sort((a, b) => a.seq - b.seq || a.at - b.at);
}

const WATCH = "invariants";
/** The conductor, once an hour: new violations since the last look become `invariant_broken` events, which the lead
 *  hears about (src/lead/wake.ts). The first look covers the last hour, not the whole history. */
export function watchInvariants(
  db: Db,
  now: number,
  log?: { warn(event: string, msg: string): void },
  settings: InvariantSettings = DEFAULT_SETTINGS,
): Violation[] {
  const last = cursors.get(db, WATCH)?.seq ?? null;
  if (last !== null && now - last < 3_600_000) return [];
  cursors.set(db, WATCH, now);
  const fresh = checkInvariants(db, last ?? now - 3_600_000, undefined, settings).filter(
    (x) => !q.invariantReported(db, now - 86_400_000, x.invariant, x.what),
  );
  for (const x of fresh) {
    event(db, "conductor", "invariant_broken", null, { invariant: x.invariant, what: x.what, seq: x.seq });
    log?.warn("invariant.broken", `${x.invariant}: ${x.what}`);
  }
  return fresh;
}
