// Your inbox: everything waiting on you. Questions Radar is asking (asks), work handed back for review, tickets parked
// after failing, rules to accept, and flags from the sleep pass. One model drives both the Herdr pane (`radar inbox
// --pane`) and the web UI:
//   every item   Enter shows it in full; `o` opens its whole context in your pager; `t` replies in your own words
//   an ask       1-9 picks an option, `r` takes Radar's recommendation (each confirmed with y), `t` answers in your words
//   review       `a` approves, `x` cancels, `t` sends it back with your note
//   parked       `a` retries, `x` cancels, `t` retries with your guidance
//   a rule       `a` accepts, `x` retires, `t` rewrites it in your words (and accepts that)
//   a flag       `a` marks it done, `x` dismisses it, `t` adds your note to what it's about
//   and anywhere `s` snoozes, `c` asks Radar about the item, `space` marks items to act on together, `?` lists the keys

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emitKeypressEvents } from "node:readline";
import { event } from "../data/db.ts";
import {
  lastMachineOffline,
  lastPrOpening,
  offlineNodes,
  prForTicket,
  prOpeningsPending,
  prOpeningsToRetry,
  recentEventsBy,
} from "../data/queries/inbox.ts";
import * as deltas from "../data/tables/deltas.ts";
import * as edits from "../data/tables/edits.ts";
import * as reviewRuns from "../data/tables/review-runs.ts";
import * as snoozes from "../data/tables/snoozes.ts";
import * as sources from "../data/tables/sources.ts";
import { forgeFor } from "../forge/router.ts";
import { runRole } from "../harness/index.ts";
import { lineDiff } from "../learn/edits.ts";
import { digest, resolveFlag } from "../learn/sleep.ts";
import { point } from "../lib/modules.ts";
import { BIN } from "../lib/self.ts";
import { local, nowMs, parseWhen } from "../lib/time.ts";
import { getEntry } from "../memory/journal.ts";
import { getBelief, getNote, listBeliefs, patchNote, trace } from "../memory/notes.ts";
import { getRule, patchRule } from "../memory/rules.ts";
import { git } from "../pool/git.ts";
import { landTicket } from "../pool/land.ts";
import { borrowGroups, capacity, type Groups, slotOfTicket } from "../pool/pool.ts";
import { findRepo } from "../pool/repos.ts";
import { unshipped } from "../pool/ship.ts";
import { createPr, settledRefs, stackBase } from "../prs/prs.ts";
import { type Ctx, perform } from "../resources/registry.ts";
import { readContext } from "../tasks/context.ts";
import { readDraft } from "../tasks/pr-draft.ts";
import { acceptProposal, isProposal } from "../tasks/proposals.ts";
import { eventsOf, getTicket, listTickets, type Ticket } from "../tasks/tickets.ts";
import { type Ask, answerAsk, getAsk, listAsks } from "./asks.ts";

/** A ticket assigned to the lead is the lead's to move on: it stays out of the person's inbox until the lead hands it
 *  over (assignee cleared) or asks about it. */
export const LEAD = "lead";

/** Core's kinds of item, and any a module adds (INBOX_SOURCES). */
export type Kind = "ask" | "review" | "parked" | "rule" | "flag" | "machine" | (string & {});
export type Action = { key: string; label: string; confirm?: string; run: (c: Ctx) => string };
export type Item = {
  kind: Kind;
  id: string;
  title: string;
  detail: string;
  since: number;
  options?: { choice: string; cost?: string; risk?: string }[];
  recommend?: number | null;
  why?: string;
  refs?: string[];
  ticket?: string | null;
  by?: string;
  /** Short facts shown as chips (what kind of work, its size, its PR). */
  facts?: string[];
  /** The worker's notes for the person, shown beside the PR rather than in it. */
  notes?: string;
  /** The detail is Markdown (a PR description), to render as GitHub would. */
  markdown?: boolean;
  links?: { label: string; url: string }[];
  actions: Action[];
  reply: { prompt: string; run: (c: Ctx, text: string) => string };
  /** Text the person may change before it goes (a message waiting in the outbox): `e` in the pane, a prefilled box in
   *  the web UI. */
  edit?: { prompt: string; text: string; run: (c: Ctx, text: string) => string };
};

const CORE_LABEL: Record<string, string> = {
  ask: "Asks: Radar needs your call",
  review: "Handed back for review",
  parked: "Parked after failing",
  rule: "Rules waiting for you",
  flag: "Flags from the sleep pass",
  machine: "Worker machines offline",
};

/** Items a module adds to the inbox: its kind, the heading its items go under, the items waiting now, and (optional)
 *  an item's whole context for `o` and for asking Radar about it; without it, the item's own detail. */
export type InboxSource = { kind: string; label: string; items: (c: Ctx) => Item[]; context?: (c: Ctx, id: string) => string };
export const INBOX_SOURCES = point<InboxSource>("inbox-sources");

/** The heading a kind of item goes under. */
export const labelOf = (kind: Kind): string => CORE_LABEL[kind] ?? INBOX_SOURCES.list().find((s) => s.kind === kind)?.label ?? kind;

/** Every kind, in the order the inbox shows them: asks first, then the work handed back, then what modules add. */
const kinds = (): Kind[] => ["ask", "review", "parked", ...INBOX_SOURCES.list().map((s) => s.kind), "rule", "flag", "machine"];

const patchT = (c: Ctx, id: string, input: Record<string, unknown>) => perform(c, "ticket", "patch", { id, input });
const appendHandoff = (c: Ctx, id: string, note: string) => {
  const t = getTicket(c.db, id);
  return [t?.handoff, `${c.actor.replace(/^human:/, "").replace(/ via .*$/, "")}: ${note}`].filter(Boolean).join("\n\n");
};

/** What an answer did to the ticket that waited on it. */
const afterAnswer = (c: Ctx, a: Ask) => {
  const t = a.ticket ? getTicket(c.db, a.ticket) : null;
  return !t ? "" : t.status === "todo" ? `. ${t.id} is back on the queue with your answer.` : `. It's in ${t.id}'s handoff.`;
};

function askItem(a: Ask): Item {
  const actions: Action[] = a.options.map((o, i) => ({
    key: String(i + 1),
    label: `option ${i + 1}`,
    confirm: `Answer "${o.choice}"?`,
    run: (c) => {
      answerAsk(c.db, c.actor, a.id, { choice: i }, { home: c.home });
      return `Answered ${a.id}: ${o.choice}${afterAnswer(c, a)}`;
    },
  }));
  if (a.recommend !== null && a.options[a.recommend])
    actions.push({
      key: "r",
      label: "take the recommendation",
      confirm: `Answer with the recommendation, "${a.options[a.recommend]?.choice}"?`,
      run: (c) => {
        answerAsk(c.db, c.actor, a.id, { recommended: true }, { home: c.home });
        return `Answered ${a.id} with the recommendation${afterAnswer(c, a)}`;
      },
    });
  return {
    kind: "ask",
    id: a.id,
    title: a.question,
    since: a.created_at,
    why: a.why,
    options: a.options,
    recommend: a.recommend,
    refs: a.context,
    ticket: a.ticket,
    by: a.asked_by,
    detail: [
      a.why ? `Why it's yours: ${a.why}` : "",
      a.escalated_why ? `From the lead: ${a.escalated_why}` : "",
      a.ticket ? `Waiting on it: ticket ${a.ticket}` : "",
      `Asked by ${a.asked_by}`,
    ]
      .filter(Boolean)
      .join("\n"),
    actions,
    reply: {
      prompt: "Your answer",
      run: (c, text) => {
        answerAsk(c.db, c.actor, a.id, { text }, { home: c.home });
        return `Answered ${a.id} in your words${afterAnswer(c, a)}`;
      },
    },
  };
}

/** When a snooze ends: in an hour, tomorrow or next Monday at 9 where you are, or an ISO duration you type (P3D). */
export function snoozeUntil(when: string): number {
  const z = Temporal.Now.zonedDateTimeISO();
  const morning = (d: Temporal.PlainDate) =>
    d.toZonedDateTime({ timeZone: z.timeZoneId, plainTime: Temporal.PlainTime.from("09:00") }).epochMilliseconds;
  if (when === "hour") return z.add({ hours: 1 }).epochMilliseconds;
  if (when === "tomorrow") return morning(z.toPlainDate().add({ days: 1 }));
  if (when === "week") return morning(z.toPlainDate().add({ days: 8 - z.dayOfWeek }));
  const ms = parseWhen(when, "snooze");
  if (ms === null || ms <= nowMs()) throw new Error("snooze until something in the future: hour, tomorrow, week, or a duration like P3D");
  return ms;
}

export function snooze(c: Ctx, kind: Kind, id: string, when: string): string {
  const until = snoozeUntil(when);
  snoozes.upsert(c.db, { kind, id, until, by: c.actor });
  event(c.db, c.actor, "snoozed", kind === "review" || kind === "parked" ? id : null, { kind, id, until });
  return `snoozed until ${local(until)}`;
}

/** Asks Radar (the lead, headless, with the item's whole context) a question about an inbox item. */
export function askAbout(c: Ctx, kind: Kind, id: string, question: string): string {
  const r = runRole(
    { db: c.db, home: c.home, cfg: c.cfg, log: c.log },
    {
      role: "lead",
      task: `The person is looking at this item in their inbox and asks you about it. Answer the question directly and briefly (a few sentences), from the context below; say what you'd do and why. Don't take any action.\n\n${clip(itemContext(c, kind, id), 40_000)}`,
      input: `Their question: ${question}`,
      timeoutMs: 180_000,
    },
  );
  if (!r.ok) throw new Error(`Radar couldn't answer: ${r.error ?? "unknown error"}`);
  event(c.db, c.actor, "asked_about", kind === "review" || kind === "parked" ? id : null, { kind, id, question });
  return r.text.trim();
}

export function inboxItems(c: Ctx, o: { snoozed?: boolean } = {}): Item[] {
  return allItems(c).filter((it) => o.snoozed || !isSnoozed(c, it));
}

function isSnoozed(c: Ctx, it: Item): boolean {
  const r = snoozes.get(c.db, { kind: it.kind, id: it.id });
  return Boolean(r && r.until > nowMs());
}

function allItems(c: Ctx): Item[] {
  // Only asks that are the person's: a worker's goes to the lead first (src/inbox/asks.ts).
  const items: Item[] = listAsks(c.db, { status: "open", for: "person" }).map(askItem);
  const t = (x: Ticket) => `${x.repo ? `[${x.repo}] ` : ""}${x.title}`;
  const askedTickets = new Set(
    listAsks(c.db, { status: "open" })
      .map((a) => a.ticket)
      .filter(Boolean),
  );
  const leadDecides = (x: Ticket) =>
    ((x.outcome === "propose" || x.outcome === "already-done") && nowMs() - x.updated_at < 86_400_000) || x.assignee === LEAD;
  // A ticket whose worker stopped to ask waits on the answers, not on a review: its asks are what's yours, and the
  // last answer puts it back on the queue (src/inbox/asks.ts).
  const heads = branchHeads();
  for (const x of listTickets(c.db, { status: ["review"] }).filter(
    (x) => !askedTickets.has(x.id) && !leadDecides(x) && x.outcome !== "asked",
  )) {
    const w = reviewWork(c, x, heads);
    const draft = w.kind === "code" ? readDraft(c.home, x.id) : null;
    const opening = w.kind === "code" ? openingState(c, x.id) : null;
    // A worker's proposal is decided like the lead decides it (src/tasks/proposals.ts); work that lands locally lands.
    const proposal = isProposal(x);
    const left = w.kind === "code" && !proposal ? unshipped(c.db, x) : null;
    const local = left?.land === "local" ? left.commits : [];
    // `leave`: the person's reason for closing it though its own commits never ship (src/pool/ship.ts).
    const done = (label: string, msg: string, confirm?: string, leave?: string): Action => ({
      key: "a",
      label,
      ...(confirm ? { confirm } : {}),
      run: (cc) => {
        if (proposal) {
          const after = acceptProposal(cc.db, cc.actor, x.id, "the person marked it done in the inbox");
          return after.status === "done"
            ? msg
            : `${x.id} goes back for one hand-back through review: its commits haven't shipped, and review opens its PR or lands it`;
        }
        patchT(cc, x.id, { status: "done", ...(leave ? { unshipped: leave } : {}) });
        return msg;
      },
    });
    const land: Action = {
      key: "a",
      label: `land on ${x.base ?? findRepo(c.db, x.repo ?? "")?.base ?? "its base"}`,
      confirm: `Land ${x.id}'s ${local.length} commit(s) locally? Nothing is pushed.`,
      run: (cc) => {
        const r = landTicket(cc.db, cc.actor, x.id);
        return `${x.id} landed on ${r.onto} (${r.commits.length} commit(s)); nothing pushed`;
      },
    };
    const actions: Action[] =
      w.kind === "pr"
        ? [done("done", `${x.id} done; Radar keeps following ${w.pr?.key}`)]
        : local.length
          ? [land]
          : w.kind === "code" && !proposal
            ? [
                // The PR the worker prepared is what's shown above, and exactly what these publish. Without a draft
                // there's nothing to publish yet: send it back to have one written.
                ...(draft && !opening?.running
                  ? [
                      { key: "p", label: "open for review", run: (cc: Ctx) => openInBackground(cc, x.id, false) },
                      { key: "d", label: "open as draft", run: (cc: Ctx) => openInBackground(cc, x.id, true) },
                    ]
                  : []),
                ...(!draft && !opening?.running
                  ? [
                      {
                        key: "w",
                        label: "prepare the PR",
                        run: (cc: Ctx) => {
                          patchT(cc, x.id, {
                            handoff: appendHandoff(
                              cc,
                              x.id,
                              "Prepare this for a pull request: write the PR draft for the committed work in the repo's conventions, fold any WIP commits into real conventional commits, and check the repo's checks still pass. Don't change the code unless writing the PR shows a gap; if it does, say so.",
                            ),
                            status: "todo",
                          });
                          return `${x.id} is queued to have its PR prepared; it comes back here when it's ready`;
                        },
                      },
                    ]
                  : []),
                done(
                  "done without a PR",
                  `${x.id} done; ${x.branch} stays a local branch`,
                  `Mark ${x.id} done without a PR? Nothing is pushed: its ${w.commits} commit(s) stay on the local branch ${x.branch}.`,
                  "the person marked it done without a PR in the inbox",
                ),
              ]
            : [done("done", `${x.id} done`)];
    actions.push({
      key: "x",
      label: "cancel",
      confirm: `Cancel ${x.id}?`,
      run: (cc) => {
        patchT(cc, x.id, { status: "cancelled" });
        return `${x.id} cancelled`;
      },
    });
    const gateRun = reviewRuns.find(c.db, { ticket: x.id }, { order: [["at", "desc"]] });
    const facts = [
      ...w.facts,
      ...(gateRun?.status === "pass" ? [`review passed${gateRun.advisory ? `, ${gateRun.advisory} advisory` : ""}`] : []),
      ...(w.kind === "code" && !draft ? ["no PR draft yet: send it back to have one written"] : []),
      ...(opening?.running ? ["opening the PR…"] : []),
      ...(opening?.failed ? [`opening failed: ${opening.failed}`] : []),
    ];
    items.push({
      kind: "review",
      id: x.id,
      since: x.updated_at,
      // A code change is shown as the pull request it would be; everything else as the worker's handoff.
      title: draft ? `${x.repo ? `[${x.repo}] ` : ""}${draft.title}` : t(x),
      detail: draft ? draft.body : x.handoff || "(no handoff note)",
      ...(draft && x.handoff ? { notes: x.handoff } : {}),
      ...(draft ? { markdown: true } : {}),
      facts,
      links: w.pr?.url ? [{ label: `${w.pr.key} (${w.pr.state.toLowerCase()})`, url: w.pr.url }] : [],
      actions,
      reply: {
        prompt: "Note to send it back with",
        run: (cc, text) => {
          patchT(cc, x.id, { handoff: appendHandoff(cc, x.id, text), status: "todo" });
          return `${x.id} is back in the queue with your note`;
        },
      },
    });
  }
  for (const x of listTickets(c.db, { status: ["backlog"] }).filter((x) => x.last_error && x.assignee !== LEAD))
    items.push({
      kind: "parked",
      id: x.id,
      title: t(x),
      since: x.updated_at,
      detail: `Parked after ${x.attempts} failed attempt(s).\nLast error: ${x.last_error}`,
      actions: [
        {
          key: "a",
          label: "retry",
          run: (cc) => {
            patchT(cc, x.id, { status: "todo" });
            return `${x.id} queued again`;
          },
        },
        {
          key: "x",
          label: "cancel",
          confirm: `Cancel ${x.id}?`,
          run: (cc) => {
            patchT(cc, x.id, { status: "cancelled" });
            return `${x.id} cancelled`;
          },
        },
      ],
      reply: {
        prompt: "Guidance for the retry",
        run: (cc, text) => {
          patchT(cc, x.id, { handoff: appendHandoff(cc, x.id, text), status: "todo" });
          return `${x.id} queued again with your guidance`;
        },
      },
    });
  // A worker machine that went offline, until it's back (the lead hears it too). Its id is the machine and when it was
  // last heard from, so dismissing one outage doesn't hide the next.
  for (const m of offlineMachines(c)) {
    const runs = m.runs.length
      ? `Its runs (${m.runs.join(", ")}) come back to the queue when their leases lapse, their commits already on the hub.`
      : "It had no runs going.";
    items.push({
      kind: "machine",
      id: m.id,
      title: `${m.name} is offline`,
      since: m.since,
      detail: `Not heard from since ${local(m.since)}. ${runs} Nothing new goes to it until it's back, and this goes away when it is.\nCheck it's on and awake, and that \`radar node\` is running there.`,
      facts: ["worker machine"],
      actions: [
        {
          key: "x",
          label: "dismiss",
          run: (cc) => snooze(cc, "machine", m.id, "P30D").replace(/^snoozed until .*/, `dismissed: ${m.name}'s next outage shows again`),
        },
      ],
      reply: {
        prompt: "Snooze for how long (hour, tomorrow, week, or a duration like PT4H)",
        run: (cc, text) => snooze(cc, "machine", m.id, text.trim()),
      },
    });
  }
  const d = digest(c.db);
  for (const r of d.proposed)
    items.push({
      kind: "rule",
      id: r.id,
      title: r.statement,
      since: r.updated_at,
      detail: `${r.domain} · ${r.scope} · ${r.strength} · from ${r.source}\n${r.evidence.length} piece(s) of evidence: ${r.evidence.join(", ")}`,
      actions: [
        {
          key: "a",
          label: "accept",
          run: (cc) => {
            patchRule(cc.db, cc.actor, r.id, { status: "accepted" });
            return `${r.id} accepted: agents follow it now`;
          },
        },
        {
          key: "x",
          label: "retire",
          run: (cc) => {
            patchRule(cc.db, cc.actor, r.id, { status: "retired" });
            return `${r.id} retired`;
          },
        },
      ],
      reply: {
        prompt: "The rule, in your words (accepted as you write it)",
        run: (cc, text) => {
          patchRule(cc.db, cc.actor, r.id, { statement: text, status: "accepted" });
          return `${r.id} reworded and accepted`;
        },
      },
    });
  for (const s of INBOX_SOURCES.list()) items.push(...s.items(c));
  for (const f of d.flags) {
    const p = f.payload as { why?: string; suggest?: string };
    items.push({
      kind: "flag",
      id: String(f.id),
      title: `${f.target}: ${p.why ?? ""}`,
      since: f.created_at,
      detail: `Suggested: ${p.suggest ?? "review"}`,
      actions: [
        {
          key: "a",
          label: "done",
          run: (cc) => {
            resolveFlag(cc.db, cc.actor, f.id, true);
            return `flag ${f.id} resolved`;
          },
        },
        {
          key: "x",
          label: "dismiss",
          run: (cc) => {
            resolveFlag(cc.db, cc.actor, f.id, false);
            return `flag ${f.id} dismissed`;
          },
        },
      ],
      reply: {
        prompt: "Your note",
        run: (cc, text) => {
          const noteId = (f.target as string).replace(/^(note|belief):/, "").split("#")[0] as string;
          const n = getNote(cc.db, noteId);
          if (n) patchNote(cc.db, cc.actor, noteId, { body: `${n.body}\n\n**${local(nowMs(), "date")}:** ${text}`.trim() });
          else event(cc.db, cc.actor, "flag_note", null, { flag: f.id, text });
          resolveFlag(cc.db, cc.actor, f.id, true);
          return n ? `Added your note to ${noteId} and resolved the flag` : `Noted, and resolved the flag`;
        },
      },
    });
  }
  return items;
}

// --------------------------------------------------------------------------------------------- the full context (o)

const clip = (s: string, n = 60_000) => (s.length > n ? `${s.slice(0, n)}\n…(cut at ${n} characters)` : s);

type Work = { kind: "pr" | "code" | "none"; commits: number; facts: string[]; pr: { key: string; url: string; state: string } | null };
const workCache = new Map<string, Work>();

/** A repo's branch heads (branch name to commit), read with one git call per repo the first time it's asked. */
function branchHeads(): (repo: string) => Map<string, string> {
  const byRepo = new Map<string, Map<string, string>>();
  return (repo) => {
    let m = byRepo.get(repo);
    if (!m) {
      m = new Map();
      for (const line of git(repo, ["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads"]).stdout.split("\n")) {
        const at = line.indexOf(" ");
        if (at > 0) m.set(line.slice(at + 1 + "refs/heads/".length), line.slice(0, at));
      }
      byRepo.set(repo, m);
    }
    return m;
  };
}

/** What a ticket handed back for review produced: a PR, commits on a branch with no PR yet, or no code at all. Cached
 * per branch head, so the inbox stays fast however often it's read. */
function reviewWork(c: Ctx, t: Ticket, heads: (repo: string) => Map<string, string>): Work {
  const pr = prForTicket(c.db, t.id, t.branch ?? "") ?? null;
  const repo = t.repo ? findRepo(c.db, t.repo) : null;
  if (!repo || !t.branch)
    return pr
      ? { kind: "pr", commits: 0, facts: [`PR ${pr.key.replace(/^[^/]+\//, "")} ${pr.state.toLowerCase()}`], pr }
      : { kind: "none", commits: 0, facts: [t.repo ? "no branch" : "no code: research or writing"], pr: null };
  const sha = heads(repo.path).get(t.branch);
  const key = `${t.id}@${sha ?? ""}@${pr?.key ?? ""}@${pr?.state ?? ""}`;
  const hit = workCache.get(key);
  if (hit) return hit;
  let w: Work;
  if (!sha)
    w = pr
      ? { kind: "pr", commits: 0, facts: [`PR ${pr.key.replace(/^[^/]+\//, "")} ${pr.state.toLowerCase()}`], pr }
      : { kind: "none", commits: 0, facts: ["no branch: nothing committed"], pr: null };
  else {
    const baseName = t.base ?? repo.base;
    // The work is what isn't on the remote yet, nor on its base here (an unpushed trunk isn't this ticket's work).
    const mine = git(repo.path, ["rev-list", `refs/heads/${t.branch}`, "--not", ...settledRefs(repo.path, repo.fetch_remote, baseName)])
      .stdout.trim()
      .split("\n")
      .filter(Boolean);
    const commits = mine.length;
    const oldest = mine.at(-1);
    const parent = oldest ? git(repo.path, ["rev-parse", "--verify", "--quiet", `${oldest}^`]) : null;
    const short = parent?.ok ? git(repo.path, ["diff", "--shortstat", parent.stdout.trim(), `refs/heads/${t.branch}`]).stdout.trim() : "";
    const m = /(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/.exec(short);
    const size = m ? `${m[1]} file${m[1] === "1" ? "" : "s"}, +${m[2] ?? 0} −${m[3] ?? 0}` : "";
    const on = commits ? (stackBase(repo.path, repo.fetch_remote, t.branch, baseName)?.base ?? baseName) : baseName;
    const facts = [
      commits ? `${commits} unpushed commit${commits === 1 ? "" : "s"} on ${t.branch}` : "nothing unpushed",
      ...(size ? [size] : []),
      ...(on !== repo.base ? [`stacked on ${on}`] : []),
    ];
    if (pr) w = { kind: "pr", commits, facts: [`PR ${pr.key.replace(/^[^/]+\//, "")} ${pr.state.toLowerCase()}`, ...facts], pr };
    else
      w = commits
        ? { kind: "code", commits, facts: [...facts, "no PR yet"], pr: null }
        : { kind: "none", commits: 0, facts: ["no code changes"], pr: null };
  }
  workCache.set(key, w);
  return w;
}

/** Whether a PR is being opened for a ticket in the background, or the last try failed (and why). */
function openingState(c: Pick<Ctx, "db">, id: string): { running: boolean; failed: string | null } {
  const last = lastPrOpening(c.db, id);
  if (!last) return { running: false, failed: null };
  if (last.kind === "pr_opening") return { running: nowMs() - last.at < 5 * 60_000, failed: null };
  if (last.kind === "pr_create_failed")
    return { running: false, failed: String((JSON.parse(last.payload) as { why?: string }).why ?? "unknown").slice(0, 200) };
  return { running: false, failed: null };
}

/** Starts opening a ticket's PR from its draft in a process of its own (pushing and GitHub take seconds; the inbox
 * and the web UI never wait on them). The result arrives as an event: pr_created, or pr_create_failed with why. */
function openInBackground(c: Pick<Ctx, "db" | "home" | "actor">, id: string, draft: boolean): string {
  if (openingState(c, id).running) return `${id}'s PR is already being opened`;
  event(c.db, c.actor, "pr_opening", id, { draft });
  const child = spawn(process.execPath, [BIN, "pr", "create", "--ticket", id, "--from-draft", ...(draft ? ["--draft"] : [])], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, RADAR_HOME: c.home.root },
  });
  child.unref();
  return `Opening ${id}'s PR${draft ? " as a draft" : ""}; it shows here when it's up`;
}

const RETRY_EVERY_MS = 2 * 60_000;
/** The soonest a failed opening is tried again when a checkout it may use is free. */
const RETRY_FREE_MS = 10_000;
/** How long an opening under way keeps a checkout for itself before it takes one. */
const OPENING_MS = 5 * 60_000;

/** Whether a PR that failed to open for a full pool is still to be opened: its ticket isn't cancelled, has no PR yet,
 *  and still has its draft. */
const stillToOpen = (c: Pick<Ctx, "db" | "home">, t: Ticket | null): t is Ticket =>
  !!t && t.status !== "cancelled" && !prForTicket(c.db, t.id, t.branch ?? "") && !!readDraft(c.home, t.id);

/** Whether a checkout `ticket`'s borrow may use is free now. */
const checkoutFree = (c: Pick<Ctx, "db">, t: Ticket): boolean => {
  if (!t.repo || !findRepo(c.db, t.repo)) return false;
  return capacity(c.db, t.repo, borrowGroups(c.db, t.id)) > 0;
};

/** PRs being opened outside a run, or waiting to be once a checkout frees, that hold no checkout yet: each keeps one
 *  of the checkouts it may use (`groups`) from new work, so opening a PR goes before the next ticket (the conductor). */
export function openingsAwaitingCheckout(c: Pick<Ctx, "db" | "home">, now = nowMs()): { ticket: string; repo: string; groups: Groups }[] {
  const out: { ticket: string; repo: string; groups: Groups }[] = [];
  for (const r of prOpeningsPending(c.db)) {
    if (r.kind === "pr_opening" && now - r.at >= OPENING_MS) continue;
    const t = getTicket(c.db, r.ticket);
    if (!stillToOpen(c, t) || !t.repo || !findRepo(c.db, t.repo) || slotOfTicket(c.db, t.id)) continue;
    out.push({ ticket: t.id, repo: t.repo, groups: borrowGroups(c.db, t.id) });
  }
  return out;
}

/** PRs that failed to open only because every checkout was busy, opened again from their draft in the background: as
 *  soon as a checkout they may use is free, and otherwise at most every two minutes each, until one goes up (or fails
 *  for another reason) or the ticket's draft is gone. Returns the tickets it retried. */
export function retryPrOpenings(
  c: Pick<Ctx, "db" | "home" | "actor">,
  now = nowMs(),
  open: (c: Pick<Ctx, "db" | "home" | "actor">, id: string, draft: boolean) => string = openInBackground,
): string[] {
  const out: string[] = [];
  for (const r of prOpeningsToRetry(c.db)) {
    if (now - r.at < RETRY_FREE_MS) continue;
    const t = getTicket(c.db, r.ticket);
    if (!stillToOpen(c, t)) continue;
    if (now - r.at < RETRY_EVERY_MS && !checkoutFree(c, t)) continue;
    const retry = (JSON.parse(r.payload) as { retry?: { draft?: boolean } }).retry;
    open(c, t.id, retry?.draft === true);
    out.push(t.id);
  }
  return out;
}

/** Opens a PR for a review item. Not offered in the inbox until PRs are prepared and shown before publishing. */
export function openPrFor(c: Ctx, t: Ticket): string {
  const repo = t.repo ? findRepo(c.db, t.repo) : null;
  if (!repo) throw new Error(`${t.id} has no repo`);
  const body = [t.handoff.trim(), t.acceptance.length ? `Done when:\n${t.acceptance.map((a) => `- ${a.text}`).join("\n")}` : ""]
    .filter(Boolean)
    .join("\n\n");
  const r = createPr({ db: c.db, cfg: c.cfg, gh: forgeFor(c) }, c.actor, {
    ticket: t,
    repo,
    cwd: repo.path,
    title: t.title,
    body,
    draft: false,
  });
  patchT(c, t.id, { status: "done" });
  return `${r.created ? "Opened" : "Already open:"} ${r.url}`;
}

function ticketContext(c: Ctx, id: string): string {
  const t = getTicket(c.db, id);
  if (!t) return `(no ticket ${id})`;
  const out = [
    `# ${t.title}`,
    `${t.id} · ${t.status} · P${t.priority}${t.repo ? ` · repo ${t.repo}` : ""}${t.branch ? ` · branch ${t.branch}` : ""}`,
  ];
  if (t.brief) out.push("## Brief", t.brief);
  if (t.acceptance.length) out.push("## Acceptance", ...t.acceptance.map((a) => `- [${a.done ? "x" : " "}] ${a.text}`));
  if (t.handoff) out.push("## Handoff", t.handoff);
  if (t.last_error) out.push("## Last error", t.last_error);
  const ctxFile = readContext(c.home, id);
  if (ctxFile) out.push("## Context", ctxFile);
  const repo = t.repo ? findRepo(c.db, t.repo) : null;
  if (repo && t.branch) {
    const base = git(repo.path, ["rev-parse", "--verify", "--quiet", `${repo.fetch_remote}/${t.base ?? repo.base}`]).ok
      ? `${repo.fetch_remote}/${t.base ?? repo.base}`
      : (t.base ?? repo.base);
    const log = git(repo.path, ["log", "--oneline", `${base}..${t.branch}`]);
    const stat = git(repo.path, ["diff", "--stat", `${base}...${t.branch}`]);
    if (log.ok) out.push(`## Commits on ${t.branch}`, log.stdout.trim() || "(none)");
    if (stat.ok && stat.stdout.trim()) out.push("## Changes", stat.stdout.trim());
  }
  out.push(
    "## History",
    ...eventsOf(c.db, id, 15)
      .reverse()
      .map((e) => `${local(e.at)}  ${e.actor}  ${e.kind}  ${e.payload === "{}" ? "" : e.payload.slice(0, 200)}`),
  );
  return out.join("\n\n");
}

function refContext(c: Ctx, ref: string): string {
  if (ref.startsWith("/") && existsSync(ref)) return `## ${ref}\n\n${clip(readFileSync(ref, "utf8"))}`;
  const [kind, ...rest] = ref.split(":");
  const id = rest.join(":");
  if (kind === "ticket") return ticketContext(c, id);
  if (kind === "note") {
    const n = getNote(c.db, id);
    return n
      ? [`## ${n.title}`, n.body, ...listBeliefs(c.db, { note: id, current: true }).map((b) => `- [${b.basis}] ${b.claim}`)].join("\n\n")
      : `(no note ${id})`;
  }
  if (kind === "belief") return getBelief(c.db, id) ? `## Belief ${id}\n\n${trace(c.db, id).join("\n")}` : `(no belief ${id})`;
  if (kind === "journal") {
    const e = getEntry(c.db, id);
    return e
      ? [`## ${e.title} (${e.type}, ${e.status})`, e.context, e.choice && `Choice: ${e.choice}`, e.why && `Why: ${e.why}`, e.body]
          .filter(Boolean)
          .join("\n\n")
      : `(no journal entry ${id})`;
  }
  if (kind === "edit") {
    const e = edits.get(c.db, id);
    return e ? `## Edit ${id} (${e.scope})\n\n${lineDiff(e.before, e.after)}` : `(no edit ${id})`;
  }
  if (kind === "source") {
    const s = sources.get(c.db, id);
    return s ? `## ${s.title}\n\n${s.path && existsSync(s.path) ? clip(readFileSync(s.path, "utf8")) : ""}` : `(no source ${id})`;
  }
  return `- ${ref}`;
}

/** Everything about an item, as text for the pager or the web UI. */
export function itemContext(c: Ctx, kind: Kind, id: string): string {
  if (kind === "ask") {
    const a = getAsk(c.db, id);
    if (!a) return `(no ask ${id})`;
    const out = [`# ${a.question}`, `${a.id} · asked ${local(a.created_at)} by ${a.asked_by}`];
    if (a.why) out.push(`Why it's yours: ${a.why}`);
    out.push(
      "## Options",
      ...a.options.map(
        (o, i) =>
          `${i + 1}. ${o.choice}${i === a.recommend ? "   ★ recommended" : ""}${o.cost ? `\n   cost: ${o.cost}` : ""}${o.risk ? `\n   risk: ${o.risk}` : ""}`,
      ),
    );
    if (a.ticket) out.push(ticketContext(c, a.ticket));
    for (const r of a.context) out.push(refContext(c, r));
    return out.join("\n\n");
  }
  if (kind === "review" || kind === "parked") return ticketContext(c, id);
  if (kind === "rule") {
    const r = getRule(c.db, id);
    if (!r) return `(no rule ${id})`;
    return [
      `# ${r.statement}`,
      `${r.id} · ${r.status} · ${r.domain} · ${r.scope} · ${r.strength} · from ${r.source}`,
      ...r.evidence.map((e) => refContext(c, e)),
    ].join("\n\n");
  }
  const source = INBOX_SOURCES.list().find((s) => s.kind === kind);
  if (source) {
    if (source.context) return source.context(c, id);
    const it = source.items(c).find((x) => x.id === id);
    return it ? [`# ${it.title}`, it.detail].join("\n\n") : `(no ${kind} ${id})`;
  }
  if (kind === "machine") {
    const m = offlineMachines(c).find((x) => x.id === id);
    if (!m) return `(${id.split("@")[0]} isn't offline now)`;
    return [
      `# ${m.name} is offline`,
      `Last heard from ${local(m.since)}.`,
      m.runs.length ? `Runs it had: ${m.runs.join(", ")}` : "No runs going.",
      "## History",
      ...machineEvents(c, m.name),
    ].join("\n\n");
  }
  const f = deltas.get(c.db, Number(id));
  return f ? [`# Flag ${id}: ${f.target}`, f.payload.why ?? "", refContext(c, f.target as string)].join("\n\n") : `(no flag ${id})`;
}

/** Worker machines Radar has noted offline (noteMachineChanges in src/machines/machines.ts), with the runs they had. */
function offlineMachines(c: Ctx): { id: string; name: string; since: number; runs: string[] }[] {
  const rows = offlineNodes(c.db);
  return rows.map((r) => {
    const last = lastMachineOffline(c.db, `machine:${r.name}`);
    const runs = last ? ((last.payload as { runs?: string[] }).runs ?? []) : [];
    const since = Number(r.last_seen ?? 0);
    return { id: `${r.name}@${since}`, name: r.name, since, runs };
  });
}

function machineEvents(c: Ctx, name: string): string[] {
  return recentEventsBy(c.db, `machine:${name}`).map((e) => `${local(e.at)}  ${e.kind}`);
}

// ------------------------------------------------------------------------------------------------------ the CLI list

export function printInbox(c: Ctx): number {
  const items = inboxItems(c);
  if (!items.length) {
    process.stdout.write("Nothing waiting on you.\n");
    return 0;
  }
  let last = "";
  for (const it of items) {
    if (it.kind !== last) {
      process.stdout.write(`\n${labelOf(it.kind)}\n`);
      last = it.kind;
    }
    process.stdout.write(`  ${it.id.padEnd(14)} ${it.title.slice(0, 110)}\n`);
  }
  process.stdout.write(`\n${items.length} item(s). Act on them with radar inbox --pane, or in the web UI.\n`);
  return 0;
}

// ---------------------------------------------------------------------------------------------- the interactive pane

type Back = "list" | "detail";
type View =
  | { name: "list" }
  | { name: "detail" }
  | { name: "help"; back: Back }
  | { name: "confirm"; prompt: string; run: () => string; back: Back }
  | { name: "input"; prompt: string; text: string; submit: (text: string) => string; back: Back }
  | { name: "snooze"; back: Back };

function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    if (!para.trim()) {
      out.push("");
      continue;
    }
    let line = "";
    for (const word of para.split(/\s+/)) {
      if (`${line} ${word}`.trim().length > width) {
        out.push(line);
        line = word;
      } else line = (line ? `${line} ` : "") + word;
    }
    out.push(line);
  }
  return out;
}

const ago = (ms: number) => {
  const s = Math.max(0, Math.round((nowMs() - ms) / 1000));
  return s < 3600 ? `${Math.round(s / 60)}m` : s < 86400 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;
};

/** Opens `text` in your editor (VISUAL, EDITOR, else vi) and returns what you saved, or null if it couldn't run. */
function editInEditor(text: string): string | null {
  const dir = mkdtempSync(join(tmpdir(), "radar-inbox-"));
  const file = join(dir, "message.md");
  writeFileSync(file, text);
  const [cmd, ...args] = (process.env.VISUAL || process.env.EDITOR || "vi").split(/\s+/);
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  process.stdout.write("\x1b[?25h\x1b[H\x1b[2J");
  const r = spawnSync(cmd as string, [...args, file], { stdio: "inherit" });
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdout.write("\x1b[?25l");
  const out = r.status === 0 ? readFileSync(file, "utf8") : null;
  rmSync(dir, { recursive: true, force: true });
  return out;
}

/** Opens `text` in your pager (PAGER, else less), handing the terminal over and taking it back. */
function page(text: string): void {
  const dir = mkdtempSync(join(tmpdir(), "radar-inbox-"));
  const file = join(dir, "context.md");
  writeFileSync(file, text);
  const [cmd, ...args] = (process.env.PAGER || "less -R").split(/\s+/);
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  process.stdout.write("\x1b[?25h\x1b[H\x1b[2J");
  spawnSync(cmd as string, [...args, file], { stdio: "inherit" });
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdout.write("\x1b[?25l");
  rmSync(dir, { recursive: true, force: true });
}

const HELP: [string, string][] = [
  ["↑↓ or j k", "move"],
  ["enter", "open the item (esc goes back)"],
  ["1-9", "an ask: choose that option (you confirm with y)"],
  ["r", "an ask: take Radar's recommendation (you confirm with y)"],
  ["a / x", "approve, accept, retry or mark done / cancel, retire or dismiss (depends on the item)"],
  ["t", "reply in your own words: answer an ask, send work back with a note, reword a rule, add a note"],
  ["e", "a message waiting for your OK: edit it in your editor (EDITOR), then send your version"],
  ["c", "ask Radar about this item (it answers from the item's full context)"],
  ["o", "open the item's full context in your pager: brief, handoff, branch, evidence, linked files"],
  ["s", "snooze it: an hour, tomorrow morning, next week, or a duration you type"],
  ["space", "mark items; a or x then acts on every marked item at once"],
  ["f", "show one kind at a time (asks, review, parked, rules, flags, all)"],
  ["q", "quit"],
];

export async function inboxPane(c: Ctx): Promise<number> {
  const out = process.stdout;
  let items: Item[] = [];
  let shown: Item[] = [];
  let sel = 0;
  let view: View = { name: "list" };
  let message = "";
  let filter: Kind | null = null;
  const marked = new Set<string>();
  const answers = new Map<string, { q: string; a: string }>();
  const kid = (it: Item) => `${it.kind}:${it.id}`;
  const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
  const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
  const accent = (s: string) => `\x1b[32m${s}\x1b[0m`;
  const key = (k: string, label: string) => `${bold(k)} ${label}`;

  const keysFor = (it: Item | undefined): string[] => {
    if (marked.size)
      return [
        key("a", `act on ${marked.size} marked`),
        key("x", `cancel or dismiss ${marked.size}`),
        key("space", "unmark"),
        key("esc", "clear marks"),
        key("?", "help"),
      ];
    if (!it) return [key("f", "filter"), key("?", "help"), key("q", "quit")];
    const digits = it.actions.filter((a) => /^\d$/.test(a.key));
    const rest = it.actions.filter((a) => !/^\d$/.test(a.key));
    return [
      ...(digits.length ? [key(`1-${digits.length}`, "choose")] : []),
      ...rest.map((a) => key(a.key, a.label)),
      ...(it.edit ? [key("e", "edit and send")] : []),
      key("t", "reply"),
      key("c", "ask Radar"),
      key("o", "context"),
      key("s", "snooze"),
      view.name === "list" ? key("⏎", "open") : key("esc", "back"),
      key("?", "help"),
    ];
  };

  const draw = () => {
    items = inboxItems(c);
    shown = filter ? items.filter((i) => i.kind === filter) : items;
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    for (const m of [...marked]) if (!shown.some((i) => kid(i) === m)) marked.delete(m);
    const rows = out.rows || 30;
    const cols = Math.min(out.columns || 100, 140);
    const cur = shown[sel];
    const counts = kinds()
      .map((k) => [k, items.filter((i) => i.kind === k).length] as const)
      .filter(([, n]) => n);
    const head = [
      bold("Radar · inbox") + dim(`   ${items.length} waiting on you`) + (filter ? `   ${accent(`showing ${filter}s`)}` : ""),
      dim(counts.map(([k, n]) => `${n} ${k}${n === 1 ? "" : "s"}`).join(" · ") || " "),
      "",
    ];
    const foot: string[] = [];
    if (view.name === "confirm") foot.push("", `${bold(view.prompt)}  ${key("y", "yes")}  ${key("n", "no")}`);
    else if (view.name === "input") foot.push("", dim(`${view.prompt} (enter sends, esc cancels):`), `› ${view.text}\x1b[7m \x1b[0m`);
    else if (view.name === "snooze")
      foot.push(
        "",
        `${bold("Snooze until")}  ${key("1", "an hour")}  ${key("2", "tomorrow 9:00")}  ${key("3", "next week")}  ${key("4", "for… (type P3D, PT6H)")}  ${key("esc", "cancel")}`,
      );
    else {
      if (message) foot.push("", message);
      foot.push("", keysFor(cur).join("   "));
    }
    const room = Math.max(3, rows - head.length - foot.length - 1);
    const body: string[] = [];
    if (view.name === "help") {
      body.push(bold("Keys"), "");
      for (const [k, d] of HELP) body.push(`  ${bold(k.padEnd(12))} ${d}`);
      body.push("", dim("Everything here is also in the web UI: radar ui"));
    } else if (!shown.length)
      body.push(filter ? `No ${filter}s waiting. f shows the rest.` : "Nothing waiting on you. This updates on its own.");
    else if (view.name === "list" || !cur) {
      const start = Math.max(0, Math.min(sel - Math.floor(room / 2), shown.length - room));
      let last = "";
      for (let i = start; i < shown.length && body.length < room; i++) {
        const it = shown[i] as Item;
        if (it.kind !== last) {
          body.push(dim(labelOf(it.kind)));
          last = it.kind;
        }
        const mark = marked.has(kid(it)) ? accent("●") : " ";
        const row = `${mark} ${it.id.padEnd(14)} ${it.title}`.slice(0, cols - 9);
        const line = `${row}${" ".repeat(Math.max(1, cols - 8 - row.length))}${dim(ago(it.since).padStart(4))}`;
        body.push(i === sel ? `\x1b[7m›${line}\x1b[0m` : ` ${line}`);
      }
    } else {
      body.push(dim(`${labelOf(cur.kind)} · ${cur.id} · waiting ${ago(cur.since)}`), "");
      body.push(...wrap(cur.title, cols - 2).map(bold), "");
      if (cur.facts?.length || cur.links?.length)
        body.push(dim([...(cur.facts ?? []), ...(cur.links ?? []).map((l) => l.url)].join(" · ")), "");
      if (cur.detail) body.push(...wrap(cur.detail, cols - 2), "");
      if (cur.notes) body.push(dim("The worker's notes for you"), ...wrap(cur.notes, cols - 2).map(dim), "");
      for (const [i, o] of (cur.options ?? []).entries()) {
        const rec = i === cur.recommend;
        body.push(`${rec ? accent("★") : " "} ${bold(String(i + 1))}  ${rec ? accent(o.choice) : o.choice}`);
        if (o.cost) body.push(dim(`      cost: ${o.cost}`));
        if (o.risk) body.push(dim(`      risk: ${o.risk}`));
      }
      if (cur.recommend !== null && cur.recommend !== undefined)
        body.push("", dim(`${accent("★")} Radar recommends option ${cur.recommend + 1}  (r takes it)`));
      if (cur.refs?.length) body.push("", dim(`Context (o opens it all): ${cur.refs.join(", ")}`));
      const qa = answers.get(kid(cur));
      if (qa) body.push("", dim(`You asked: ${qa.q}`), ...wrap(`Radar: ${qa.a}`, cols - 2).map(accent));
      if (body.length > room) body.splice(room - 1, body.length, dim("… more: o opens the full context"));
    }
    out.write(`\x1b[H\x1b[2J${[...head, ...body, ...foot].join("\n")}`);
  };
  const act = (fn: () => string) => {
    try {
      message = accent(`✓ ${fn()}`);
    } catch (e) {
      message = `\x1b[31m✗ ${(e as Error).message}\x1b[0m`;
    }
  };
  const batch = (keyName: "a" | "x") => {
    const targets = shown.filter((i) => marked.has(kid(i)));
    const runnable = targets.map((i) => [i, i.actions.find((a) => a.key === keyName)] as const).filter(([, a]) => a);
    if (!runnable.length) return void (message = "None of the marked items has that action.");
    view = {
      name: "confirm",
      back: "list",
      prompt: `${runnable[0]?.[1]?.label ?? keyName} ${runnable.length} item(s)?`,
      run: () => {
        let ok = 0;
        const failed: string[] = [];
        for (const [i, a] of runnable) {
          try {
            a?.run(c);
            ok++;
          } catch (e) {
            failed.push(`${i.id}: ${(e as Error).message}`);
          }
        }
        marked.clear();
        if (failed.length) throw new Error(`${ok} done, ${failed.length} failed: ${failed.join("; ")}`);
        return `${ok} item(s) done`;
      },
    };
  };

  out.write("\x1b[?25l");
  emitKeypressEvents(process.stdin);
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  draw();
  const timer = setInterval(() => (view.name === "list" || view.name === "detail") && draw(), 3000);
  return await new Promise<number>((resolve) => {
    const quit = () => {
      clearInterval(timer);
      out.write("\x1b[?25h\x1b[H\x1b[2J");
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
      process.stdin.pause();
      resolve(0);
    };
    process.stdin.on("keypress", (s: string | undefined, k: { name?: string; ctrl?: boolean } | undefined) => {
      if (k?.ctrl && k.name === "c") return quit();
      const name = k?.name ?? s;
      const cur = shown[sel];
      if (view.name === "input") {
        const v = view;
        if (name === "escape") view = { name: v.back };
        else if (name === "return" || name === "enter") {
          if (v.text.trim()) {
            view = { name: v.back };
            if (v.prompt.startsWith("Ask Radar")) {
              message = dim("Asking Radar…");
              draw();
            }
            act(() => v.submit(v.text.trim()));
          } else view = { name: v.back };
        } else if (name === "backspace") v.text = [...v.text].slice(0, -1).join("");
        else if (s && !k?.ctrl && s >= " ") v.text += s;
        return draw();
      }
      if (view.name === "confirm") {
        const v = view;
        if (name === "y" || name === "return" || name === "enter") {
          view = { name: "list" };
          act(v.run);
        } else if (name === "n" || name === "escape") view = { name: v.back };
        return draw();
      }
      if (view.name === "snooze") {
        const v = view;
        const it = cur;
        if (name === "escape" || !it) view = { name: v.back };
        else if (name === "1" || name === "2" || name === "3") {
          view = { name: "list" };
          act(() => snooze(c, it.kind, it.id, { "1": "hour", "2": "tomorrow", "3": "week" }[name]));
        } else if (name === "4")
          view = {
            name: "input",
            prompt: "Snooze for (an ISO duration: P3D is three days, PT6H six hours)",
            text: "P",
            back: "list",
            submit: (t) => snooze(c, it.kind, it.id, t.toUpperCase()),
          };
        return draw();
      }
      if (view.name === "help") {
        view = { name: view.back };
        return draw();
      }
      const back: Back = view.name === "detail" ? "detail" : "list";
      message = "";
      if (name === "q") return quit();
      if (name === "?") view = { name: "help", back };
      else if (name === "down" || name === "j") sel = Math.min(shown.length - 1, sel + 1);
      else if (name === "up" || name === "k") sel = Math.max(0, sel - 1);
      else if (name === "return" || name === "enter") view = { name: "detail" };
      else if (name === "escape" || name === "b") marked.size && view.name === "list" ? marked.clear() : (view = { name: "list" });
      else if (name === "f") {
        const all = kinds();
        filter = filter === null ? (all[0] as Kind) : (all[all.indexOf(filter) + 1] ?? null);
        sel = 0;
      } else if (name === "space" && cur) {
        marked.has(kid(cur)) ? marked.delete(kid(cur)) : marked.add(kid(cur));
        sel = Math.min(shown.length - 1, sel + 1);
      } else if (marked.size && (name === "a" || name === "x")) batch(name);
      else if (name === "o" && cur) page(itemContext(c, cur.kind, cur.id));
      else if (name === "s" && cur) view = { name: "snooze", back };
      else if (name === "t" && cur) view = { name: "input", prompt: cur.reply.prompt, text: "", back, submit: (t) => cur.reply.run(c, t) };
      else if (name === "e" && cur?.edit) {
        const edit = cur.edit;
        const text = editInEditor(edit.text);
        if (text?.trim()) act(() => edit.run(c, text));
      } else if (name === "c" && cur)
        view = {
          name: "input",
          prompt: "Ask Radar about this",
          text: "",
          back: "detail",
          submit: (q) => {
            answers.set(kid(cur), { q, a: askAbout(c, cur.kind, cur.id, q) });
            return "Radar answered (below)";
          },
        };
      else if (cur) {
        const a = cur.actions.find((x) => x.key === name);
        if (a?.confirm) view = { name: "confirm", prompt: a.confirm, run: () => a.run(c), back };
        else if (a) act(() => a.run(c));
      }
      draw();
    });
  });
}
