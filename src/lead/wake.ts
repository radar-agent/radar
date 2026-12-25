// Waking the lead. The lead only acts when prompted, so code delivers what needs its judgement at each point it could
// otherwise miss it; nothing relies on the lead remembering to listen.
//   - leadEvents(): what's happened since the lead last heard, from the event log, as short lines.
//   - The person's message: the prompt hook hands the lead whatever's waiting with it (leadBriefing()).
//   - The end of each turn: the stop hook (`radar hook stop`) hands it whatever came in meanwhile (leadNews()), or,
//     for a harness with an extension, the extension asks when a run settles and sends the news in itself.
//   - While idle: an extension that asks for news beats a heartbeat each time (listenerAlive()). For a harness with
//     none, LeadWaker, run by the conductor every tick, wakes it once news has waited WAIT_MS: one short line typed
//     through deliverToLead (src/lead/deliver.ts). It moves its own cursor (lead-woken), never the lead's: the news
//     itself still reaches the lead by `radar events` or as the woken turn ends. leadWake: quiet turns that off.
//   - `radar events [--wait]`: reads the news by hand (and moves the cursor), or blocks until there is some, beating
//     the heartbeat while it waits. `--kinds` / `--skip-kinds` choose which kinds of news end the wait.

import { allCapabilities, capabilitiesChangedBy } from "../context/capabilities.ts";
import type { Db } from "../data/db.ts";
import {
  answersInSince,
  askQuestion,
  LEAD_NEWS_KINDS,
  landingAfter,
  lastEventSeq,
  leadNewsEvents,
  type NewsEvent,
  ticketOutcome,
  ticketState,
  ticketTitle,
} from "../data/queries/wake.ts";
import * as asks from "../data/tables/asks.ts";
import * as cursors from "../data/tables/cursors.ts";
import { getAsk } from "../inbox/asks.ts";
import { isPerson } from "../lib/actor.ts";
import { type Config, DEFAULT_CONFIG } from "../lib/config.ts";
import type { Logger } from "../lib/log.ts";
import { point } from "../lib/modules.ts";
import { local, nowMs } from "../lib/time.ts";
import { isLead } from "../tasks/tickets.ts";
import { currentLeadHarness, DeliverState, deliverToLead, type LeadIO } from "./deliver.ts";

/** One line of news; `kind` is the event kind it comes from (leadNewsKinds()). `quiet`: it reaches the lead with its
 *  next news or turn, and never wakes it on its own. */
export type LeadItem = { seq: number; at: number; text: string; kind?: string; quiet?: boolean };

/** A kind of event a module makes news of: `text` is the line the lead reads, from the event's payload, or null when
 *  this one isn't news. */
export type NewsKind = { kind: string; text: (payload: Record<string, unknown>, event: NewsEvent) => string | null; quiet?: boolean };
export const NEWS = point<NewsKind>("lead-news");

/** Every event kind that can be news to the lead: core's and the loaded modules' (`radar events --kinds` picks among
 *  them). */
export const leadNewsKinds = (): string[] => [
  ...new Set([...LEAD_NEWS_KINDS, ...NEWS.list().map((n) => n.kind), ...allCapabilities().flatMap((c) => c.events ?? [])]),
];

/** A change the person made to what the lead may do, in words: what it touched, and which capabilities it moves. */
function capabilityNews(kind: string, p: Record<string, unknown>): string | null {
  const caps = capabilitiesChangedBy(kind, p);
  if (!caps.length) return null;
  const what =
    kind === "autonomy_set"
      ? `${p.stream ? `stream ${String(p.stream)}` : "General"}'s ${({ max: "ceiling", level: "level", pin: "pin" } as Record<string, string>)[String(p.field)] ?? String(p.field)} from ${String(p.from)} to ${String(p.to)}`
      : kind === "config_updated"
        ? Object.keys((p.changes as Record<string, unknown>) ?? {}).join(", ")
        : kind === "service_grant"
          ? `${String(p.service)} ${String(p.action)} to ${String(p.grant)}`
          : kind.replace(/_/g, " ");
  return `the person changed ${what}, which decides: ${caps.map((c) => c.title.charAt(0).toLowerCase() + c.title.slice(1)).join("; ")}. radar autonomy shows what you may do now`;
}

const cursorOf = (db: Db, name = "lead"): number | null => cursors.get(db, name)?.seq ?? null;
export const setCursor = (db: Db, seq: number, name = "lead") => cursors.advance(db, name, seq);
const maxSeq = (db: Db) => lastEventSeq(db);

const WATCH = "lead-watch";
/** Beaten by whatever listens for news on the lead's behalf and delivers it itself: a harness extension each time it
 *  asks, `radar events --wait` while it waits (0 clears it). */
export const beatListener = (db: Db, at: number) => cursors.set(db, WATCH, at);
/** Something delivers the lead's news itself (its heartbeat is recent), so the conductor doesn't type it. */
export const listenerAlive = (db: Db, now = nowMs()) => now - (cursorOf(db, WATCH) ?? 0) < 30_000;

/** Where the lead's reading starts: its cursor, or (the first time) now, so it isn't handed the whole history. */
export function leadCursor(db: Db): number {
  const c = cursorOf(db);
  if (c !== null) return c;
  const now = maxSeq(db);
  setCursor(db, now);
  return now;
}

const quote = (s: string, n = 90) => `“${s.length > n ? `${s.slice(0, n - 1)}…` : s}”`;
/** A text's first non-blank line, cut to `n` characters: how news quotes an error or a handoff. */
export const first = (s: string | null | undefined, n = 160) => {
  const l =
    (s ?? "")
      .trim()
      .split("\n")
      .find((x) => x.trim()) ?? "";
  return l.length > n ? `${l.slice(0, n - 1)}…` : l;
};

/** The lead's line for a checkout step that failed: whom it was blamed on (src/machines/health.ts), and what waits. */
function setupNews(p: Record<string, unknown>, ticket: string | null, out: string): string {
  const head = `${p.repo}'s ${p.step} step failed on ${p.machine}${out ? ` (${first(out, 200)})` : ""}, so ${ticket}'s agent didn't start (no attempt spent)`;
  const until = local(Number(p.retry_at), "time");
  const steps = `the steps are the person's (radar repo step ${p.repo})`;
  if (p.stops === true)
    return `${head}. It failed for ticket after ticket with nowhere else to run ${p.repo}'s work, so ${p.repo}'s work waits for ${p.machine}: one ticket tries at ${until}, the wait doubling each time. The person is asked in their inbox to fix it (it's the machine, such as Docker not running, or the step: ${steps}); their answer tries again at once`;
  if (p.blame === "ticket" && !p.spread)
    return `${head}. Only ${ticket} waits, until ${until}; ${p.repo}'s other work goes on. If its branch lacks something the step needs (added on its base since), no agent can rebase it, as the step runs first: ${steps}, so tell them the step should skip what isn't there`;
  const where =
    p.blame === "ticket"
      ? `${ticket} waits until ${until}, and ${p.repo}'s tickets that can ready a checkout still run`
      : `it goes to another machine${Array.isArray(p.elsewhere) ? ` (${(p.elsewhere as string[]).join(", ")})` : ""}, and ${p.machine} gets no ${p.repo} work until ${until}`;
  return `${head}: ${where}. It failed for other tickets too, so it's the repo's step or the machine, not one branch: tell the person now, with the output; ${steps}, and radar machine recheck ${p.machine} ${p.repo} tries again once it's fixed`;
}

/** What needs the lead since event `after`. Things the person or the lead did themselves aren't news to the lead. */
export function leadEvents(db: Db, after: number, askLeadMs = DEFAULT_CONFIG.askLeadMs): { items: LeadItem[]; last: number } {
  const rows = leadNewsEvents(db, after, leadNewsKinds());
  const fromModules = new Map(NEWS.list().map((n) => [n.kind, n]));
  const title = (id: string | null) => (id ? (ticketTitle(db, id) ?? "") : "");
  const ticketRow = (id: string | null) => (id ? ticketState(db, id) : undefined);
  const items: LeadItem[] = [];
  const denied = new Map<string, { n: number; last: string; seq: number; at: number }>();
  for (const r of rows) {
    const byPersonOrLead = r.actor.startsWith("human:") || r.actor === "agent:lead";
    const p = JSON.parse(r.payload) as Record<string, unknown>;
    const news = fromModules.get(r.kind);
    const changed = isPerson(r.actor) ? capabilityNews(r.kind, p) : null;
    if (changed) items.push({ seq: r.seq, at: r.at, text: changed, kind: r.kind });
    if (news) {
      const text = news.text(p, r);
      if (text) items.push({ seq: r.seq, at: r.at, text, kind: r.kind, ...(news.quiet ? { quiet: true } : {}) });
    } else if (r.kind === "released" && !byPersonOrLead) {
      const t = ticketRow(r.ticket);
      const to = p.to as string;
      const name = `${r.ticket} ${quote(title(r.ticket))}`;
      const outcome = ticketOutcome(db, r.ticket as string);
      if (to === "review" && (outcome === "propose" || outcome === "already-done"))
        items.push({
          seq: r.seq,
          at: r.at,
          text: `${name}'s worker says ${outcome === "propose" ? "the brief should change" : "it's already done"}: ${first(t?.handoff)}. Check it against the code, then radar proposal accept|reject ${r.ticket} --why "…"`,
        });
      else if (to === "review" && landingAfter(db, r.ticket as string, r.seq)) {
        // It passed and Radar tried to land it: the landed, land_conflict or land_failed line says how that went.
      } else if (to === "review" && (t?.outcome === "asked" || /(?:^|\n\n)Asked: .* \(ask-[a-z0-9]+\)$/s.test(t?.handoff ?? "")))
        items.push({
          seq: r.seq,
          at: r.at,
          text: `${name}'s worker stopped to ask the person something; it goes back on the queue by itself once every ask on it is answered`,
        });
      else if (to === "review")
        items.push({ seq: r.seq, at: r.at, text: `${name} is back for review${t?.handoff ? `: ${first(t.handoff)}` : ""}` });
      // A round its run keeps (released in_progress, handed to review): the run goes on following its PR.
      else if (to === "in_progress" && p.handed === "review")
        items.push({
          seq: r.seq,
          at: r.at,
          text: `${name} handed back its round, and its workflow follows the PR again${t?.handoff ? `: ${first(t.handoff)}` : ""}`,
        });
      else if (to === "done") items.push({ seq: r.seq, at: r.at, text: `${name} finished` });
      else if (to === "cancelled")
        items.push({ seq: r.seq, at: r.at, text: `${name} was cancelled by its worker${t?.handoff ? `: ${first(t.handoff)}` : ""}` });
      else if (p.parked)
        items.push({ seq: r.seq, at: r.at, text: `${name} parked after ${p.attempts} failed attempts: ${first(t?.last_error)}` });
      else if (p.retry_at)
        items.push({
          seq: r.seq,
          at: r.at,
          text: `${name} failed (attempt ${p.attempts}), retrying at ${local(p.retry_at as number, "time")}: ${first(t?.last_error)}`,
        });
    } else if (r.kind === "asked" && r.actor.startsWith("agent:")) {
      // A worker's ask comes to the lead first (src/inbox/asks.ts).
      const a = getAsk(db, String(p.ask));
      const who = r.ticket ? `${r.ticket}'s worker` : r.actor.replace(/^agent:/, "");
      if (a?.status === "open" && a.for_whom === "lead") {
        const by = local(a.created_at + askLeadMs, "time");
        items.push({
          seq: r.seq,
          at: r.at,
          text: `${who} asks you (${a.id}): ${quote(a.question, 160)}${a.options.length ? ` Options: ${a.options.map((o, i) => `${i + 1}. ${o.choice}`).join("; ")}.` : ""} Answer it if the brief, the code, memory or the person's rules and decisions settle it: radar answer ${a.id} "<answer>" (or the option's number); its ticket goes back on the queue once its asks are answered. If it's truly the person's call, pass it on with what you know: radar ask escalate ${a.id} --why "…" [--recommend n]. Unhandled, it goes to them by itself at ${by}.`,
        });
      } else if (a?.status === "open")
        items.push({ seq: r.seq, at: r.at, text: `${who} filed ${p.ask} in the person's inbox (${quote(String(p.question ?? ""), 100)})` });
    } else if (r.kind === "ask_escalated" && r.actor === "conductor") {
      items.push({
        seq: r.seq,
        at: r.at,
        text: `${p.ask} went to the person's inbox: ${String(p.why ?? "")} Answer the next ones sooner, or pass them on with what you know.`,
      });
    } else if (r.kind === "landed" && r.actor === "radar") {
      const n = (p.commits as string[] | undefined)?.length ?? 0;
      items.push({
        seq: r.seq,
        at: r.at,
        text: `${r.ticket} ${quote(title(r.ticket))} passed review and Radar landed it on ${p.onto} (${n} commit${n === 1 ? "" : "s"}); nothing to do`,
      });
    } else if (r.kind === "land_failed") {
      items.push({
        seq: r.seq,
        at: r.at,
        text: `${r.ticket} ${quote(title(r.ticket))} passed review and lands locally, but Radar couldn't land it (${first(String(p.why ?? "see its handoff"), 160)}): yours to land (radar trunk land ${r.ticket}; --push when the repo's trunk_push allows)`,
      });
    } else if (r.kind === "script_failed") {
      // The next role in line takes the work: nothing for the lead to do now, but a script that keeps failing is its to fix.
      items.push({
        seq: r.seq,
        at: r.at,
        quiet: true,
        text: `${r.ticket} ${quote(title(r.ticket))}: its ${p.role} script failed (${first(String(p.why ?? ""), 200)}), so the next role in line takes it, no attempt spent; what it printed is in its handoff`,
      });
    } else if (r.kind === "land_conflict") {
      items.push({
        seq: r.seq,
        at: r.at,
        text: `${r.ticket} ${quote(title(r.ticket))} passed review but doesn't apply on ${p.onto}: back to its worker to rebase (round ${p.round}), then it's reviewed and lands by itself`,
      });
    } else if (r.kind === "trunk_push_failed") {
      items.push({
        seq: r.seq,
        at: r.at,
        text: `Radar landed ${r.ticket} on ${p.trunk} but couldn't push it: ${first(String(p.why ?? ""), 200)}`,
      });
    } else if (r.kind === "answers_in") {
      items.push({
        seq: r.seq,
        at: r.at,
        text: `${r.ticket} ${quote(title(r.ticket))}: every ask on it is answered, so it's back on the queue with the answers in its handoff. Nothing to do unless it shouldn't run (radar status ${r.ticket} backlog)`,
      });
    } else if (r.kind === "answered" && r.actor.startsWith("human:") && !isLead(r.actor)) {
      // The lead's own answers (`human:<you> via lead` from its attended session) aren't news to it.
      // A ticket that waited on the answer requeues itself once every ask is in (answers_in); any other ticket's next
      // step is the lead's call.
      const t = ticketRow(r.ticket);
      const q = askQuestion(db, String(p.ask)) ?? "";
      const said = `the person answered ${p.ask}${r.ticket ? ` on ${r.ticket} ${quote(title(r.ticket))}` : ""} (${quote(q, 80)}): ${quote(String(p.answer ?? ""), 160)}`;
      const requeued = r.ticket && answersInSince(db, r.ticket, r.seq);
      const open = r.ticket ? asks.count(db, { ticket: r.ticket, status: "open" }) : 0;
      items.push({
        seq: r.seq,
        at: r.at,
        text:
          !r.ticket || !t
            ? said
            : requeued
              ? `${said}. It's in its handoff`
              : t.outcome === "asked"
                ? `${said}. It still waits on ${open} more ask(s), and goes back on the queue by itself once they're answered`
                : `${said}. It's in its handoff; the ticket is still ${t.status}. If it should run on that answer: radar status ${r.ticket} todo`,
      });
    } else if (r.kind === "pr_settled") {
      items.push({ seq: r.seq, at: r.at, text: `${p.pr} is ${p.waiting} (${p.url})` });
    } else if (r.kind === "pr_closed" && p.followed !== false) {
      const closed = (p.closed as string[] | undefined) ?? [];
      const withdrawn = (p.withdrawn as string[] | undefined) ?? [];
      const also = [
        closed.length ? `closed ${closed.join(", ")}` : "",
        withdrawn.length ? `withdrew ${withdrawn.length === 1 ? "the ask" : "the asks"} ${withdrawn.join(", ")}` : "",
      ].filter(Boolean);
      items.push({
        seq: r.seq,
        at: r.at,
        text: `${p.pr} was ${String(p.state).toLowerCase()}${also.length ? `; Radar ${also.join(" and ")}` : ""}`,
      });
    } else if (r.kind === "pr_gone_before_start") {
      items.push({
        seq: r.seq,
        at: r.at,
        text: `${r.ticket} ${quote(title(r.ticket))} didn't start: ${p.pr} was ${String(p.state).toLowerCase()} first. It's yours in the backlog: cancel it (radar status ${r.ticket} cancelled), or re-brief it and queue it if the work still matters`,
      });
    } else if (r.kind === "pr_superseded") {
      items.push({
        seq: r.seq,
        at: r.at,
        text: `${p.pr} looks superseded (${p.how === "worker" ? `its round says so${p.by ? `: by ${p.by}` : ""}` : "its head merged onto its base changes nothing"}): Radar asked the person whether to close it, and runs no rounds on it meanwhile${r.ticket ? `. Decide its round's case if it's waiting: radar proposal accept|reject ${r.ticket} --why "…"` : ""}`,
      });
    } else if (r.kind === "pr_base_build") {
      const sha = String(p.sha ?? "").slice(0, 10) || "its merge commit";
      items.push({
        seq: r.seq,
        at: r.at,
        text:
          p.result === "red"
            ? `${p.pr} merged, and the build of ${sha} on ${p.base} failed (${((p.failing as string[] | undefined) ?? []).join(", ")}). ${r.ticket} is yours in the backlog: file a fix onto ${p.base} or revert, then cancel or close it`
            : p.result === "green"
              ? `${p.pr} merged, and the build of ${sha} on ${p.base} is green${r.ticket ? `: ${r.ticket} is done` : ""}`
              : `${p.pr} merged, but the build of ${sha} on ${p.base} didn't pass or fail within a day; Radar stopped waiting${r.ticket ? ` and closed ${r.ticket}` : ""}`,
      });
    } else if (r.kind === "lead_pending") {
      const due = (p.items as { kind: string; id: string; since: number; text: string }[] | undefined) ?? [];
      const mins = (since: number) => Math.max(1, Math.round((r.at - since) / 60_000));
      items.push({
        seq: r.seq,
        at: r.at,
        text: `Still waiting on your decision (radar now lists them all):${due.map((x) => `\n  - ${x.text} (${mins(x.since)} min)`).join("")}\n  Answer or pass on each ask (radar answer | radar ask escalate), decide each proposal (radar proposal accept|reject <id> --why "…"), and land, requeue or close what's assigned to you`,
      });
    } else if (r.kind === "pr_escalated") {
      const found = (p.items as string[] | undefined) ?? [String(p.item)];
      items.push({
        seq: r.seq,
        at: r.at,
        text: p.ask
          ? `${p.pr} still has ${found.join(", ")} after two rounds: ${p.ask} asks you what should happen. Answer it (radar answer ${p.ask} 1 gives each one more round, with any guidance), or pass it on with what you know (radar ask escalate ${p.ask} --why "…")`
          : `${p.pr} still has ${found.join(", ")} after two rounds; it's in the person's inbox`,
      });
    } else if (r.kind === "pr_review_drafted") {
      items.push({ seq: r.seq, at: r.at, text: `a review of ${p.pr} is drafted and waiting for the person to post (${p.ask})` });
    } else if (r.kind === "pr_rerequested" || r.kind === "pr_rerequest_failed") {
      const who = ((p.requests as { reviewer: string }[] | undefined) ?? []).map((x) => x.reviewer);
      const whose = who.map((x) => `${x}'s`).join(" and ");
      // The lead's own re-request isn't news to it.
      if (r.kind === "pr_rerequested" && !p.by)
        items.push({
          seq: r.seq,
          at: r.at,
          text: `Radar re-requested ${whose} review on ${p.pr}: everything they asked to change is addressed${p.url ? ` (${p.url})` : ""}`,
        });
      else if (r.kind === "pr_rerequest_failed")
        items.push({
          seq: r.seq,
          at: r.at,
          text: `Radar couldn't re-request ${whose} review on ${p.pr}: ${first(String(p.why ?? ""), 200)}. Ask them on the PR, or retry: radar pr rerequest ${p.pr}`,
        });
    } else if (r.kind === "pr_review_requested") {
      // The lead's own request isn't news to it.
      if (!p.by)
        items.push({
          seq: r.seq,
          at: r.at,
          text: `Radar requested the person's review on ${p.pr} by ${p.author} ("${first(String(p.title ?? ""), 100)}"): nobody was reviewing it (${p.url})`,
        });
    } else if (r.kind === "pr_review_request_failed") {
      if (!p.by)
        items.push({
          seq: r.seq,
          at: r.at,
          text: `Radar couldn't request the person's review on ${p.pr}: ${first(String(p.why ?? ""), 200)}. It won't retry by itself: radar pr request-review ${p.pr}`,
        });
    } else if (r.kind === "pr_reviewed") {
      items.push({ seq: r.seq, at: r.at, text: `Radar's review of ${p.pr} is posted: ${p.url}` });
    } else if (r.kind === "rule_departed" && !byPersonOrLead) {
      items.push({
        seq: r.seq,
        at: r.at,
        text: `${r.ticket ? `${r.ticket}'s worker` : "an agent"} broke rule ${p.rule} on purpose: ${first(String(p.why ?? ""), 200)}`,
      });
    } else if (r.kind === "review_stepback") {
      items.push({
        seq: r.seq,
        at: r.at,
        text: `${r.ticket} isn't converging in review (${p.why}): parked; ${p.ticket} steps back and proposes what to do instead`,
      });
    } else if (r.kind === "pr_stepback") {
      items.push({
        seq: r.seq,
        at: r.at,
        text: `${p.pr} isn't converging (${p.why}): no more rounds; ${p.ticket} steps back and proposes what to do instead`,
      });
    } else if (r.kind === "workers_held" && p.continues === true) {
      // Another worker meeting a hold already announced: the hold's extended, which isn't news.
    } else if (r.kind === "workers_held" && p.kind === "limit") {
      items.push({
        seq: r.seq,
        at: r.at,
        text: `${p.account ?? "claude/subscription"} hit a usage limit (${first(String(p.why ?? ""), 120)}): held until ${local(Number(p.until))}. Roles with another configuration fall through to it; one with nothing else waits (radar models)`,
      });
    } else if (r.kind === "workers_held" && p.kind === "login") {
      items.push({
        seq: r.seq,
        at: r.at,
        text: `${p.account ?? "a connection"} isn't logged in (${first(String(p.why ?? ""), 120)}), so nothing starts on it: the person is asked in their inbox to log in, and their answer starts work on it again. Roles with another configuration use it meanwhile; don't start the logged-out agent yourself to check`,
      });
    } else if (r.kind === "budget_reached") {
      items.push({
        seq: r.seq,
        at: r.at,
        text: `${p.account} reached its $${p.usd} ${p.window} cap ($${Number(p.spent).toFixed(2)} spent)${p.action === "hold" ? "; held until it resets, so roles fall through to their next configuration" : "; it's a warning, nothing stopped"}. If it matters, suggest cheaper configurations for low-stakes work (radar models brief)`,
      });
    } else if (r.kind === "machine_offline") {
      const runs = (p.runs as string[] | undefined) ?? [];
      items.push({
        seq: r.seq,
        at: r.at,
        text: `the worker machine ${p.machine} went offline (not heard from for two minutes)${runs.length ? `; its runs (${runs.join(", ")}) stop themselves and come back to the queue when their leases lapse, their commits already on the hub` : ""}. Nothing new goes to it until it's back`,
      });
    } else if (r.kind === "setup_failed") {
      const out = String(p.output ?? "")
        .trim()
        .split("\n")
        .slice(-2)
        .join(" | ");
      items.push({
        seq: r.seq,
        at: r.at,
        text: setupNews(p, r.ticket, out),
      });
    } else if (r.kind === "docker_over") {
      const g = (n: unknown) => `${(Number(n) / 1e9).toFixed(1)} GB`;
      const short = p.free !== null && p.free !== undefined && Number(p.free) < Number(p.floor);
      items.push({
        seq: r.seq,
        at: r.at,
        text: `Docker is still over its disk budget after pruning (which freed ${g(p.freed ?? 0)}): ${g(p.total)} used of ${g(p.max)}${p.free === null || p.free === undefined ? "" : `, ${g(p.free)} free of the ${g(p.floor)} it needs`} (images ${g(p.images)}, build cache ${g(p.cache)}, volumes ${g(p.volumes)}).${short ? " Until there's room, no work starts in a checkout on this machine." : ""} What's left is tagged images, volumes and the cache they share, which Radar doesn't delete. Find who builds them (docker images) and file the cleanup in that repo, or tell the person: a bigger Docker disk (Docker Desktop: Settings, Resources) or the budget (radar pool docker)`,
      });
    } else if (r.kind === "slot_broken") {
      const [repo, slot] = String(p.slot ?? "").split("/slot-");
      items.push({
        seq: r.seq,
        at: r.at,
        text: `the checkout ${p.slot} is broken and out of use (${String(p.why ?? "").split("\n")[0]}). \`radar pool repair ${repo} ${slot}\` frees it once it's clean, ending a merge, rebase or cherry-pick left in progress; --save keeps uncommitted changes on a salvage ref first`,
      });
    } else if (r.kind === "machine_online") {
      items.push({ seq: r.seq, at: r.at, text: `the worker machine ${p.machine} is back online` });
    } else if (r.kind === "machine_refused") {
      items.push({
        seq: r.seq,
        at: r.at,
        text: `the worker machine ${p.machine} gets no work: ${p.why}. Tell the person; it's theirs to update`,
      });
    } else if (r.kind === "run_salvaged") {
      items.push({
        seq: r.seq,
        at: r.at,
        text: `${r.ticket} ${quote(title(r.ticket))}: its run on ${p.machine} was cut off from the hub (${p.why}); its uncommitted work is at ${p.ref} (its commits were already on the branch). Its next worker can take what's useful: git log -p ${p.ref}`,
      });
    } else if (["stream_starved", "chain_dead", "parked_planned", "stream_hold_overdue"].includes(r.kind)) {
      // What isn't happening (src/tasks/drive.ts), when the stream's autonomy sends it to the lead.
      if (p.to === "lead") items.push({ seq: r.seq, at: r.at, text: String(p.text ?? "") });
    } else if (r.kind === "plan_applied") {
      // A plan pass filled a starved stream (src/tasks/planpass.ts): the lead hears what was queued, without a wake.
      const ids = [...((p.queued as string[]) ?? []), ...((p.created as string[]) ?? [])];
      items.push({
        seq: r.seq,
        at: r.at,
        quiet: true,
        kind: r.kind,
        text: ids.length
          ? `plan pass ${r.ticket} queued ${ids.length} in ${p.stream === "general" ? "General" : `stream ${p.stream}`} (${p.why}): ${ids.map((id) => `${id} ${quote(title(id), 50)}`).join(", ")}`
          : `plan pass ${r.ticket} found nothing to queue in ${p.stream === "general" ? "General" : `stream ${p.stream}`}: ${p.why}`,
      });
    } else if (r.kind === "plan_failed") {
      items.push({
        seq: r.seq,
        at: r.at,
        text: `plan pass ${r.ticket} for ${p.stream === "general" ? "General" : `stream ${p.stream}`} couldn't be applied: ${first(String(p.why ?? ""), 200)}. Plan that stream's next batch yourself`,
      });
    } else if (r.kind === "pr_create_failed") {
      items.push({
        seq: r.seq,
        at: r.at,
        text: p.retry
          ? `opening ${r.ticket}'s PR waits for a checkout (${first(String(p.why ?? ""), 200)}); Radar opens it by itself once one frees: nothing to do`
          : `opening ${r.ticket}'s PR failed: ${first(String(p.why ?? ""), 200)}`,
      });
    } else if (r.kind === "pr_close_failed") {
      items.push({
        seq: r.seq,
        at: r.at,
        text: `closing ${p.pr} as ${p.ask} answered failed: ${first(String(p.why ?? ""), 200)}. Close it yourself (radar pr close ${p.pr} --why "…") or tell the person why it can't be`,
      });
    } else if (r.kind === "meeting_read") {
      items.push({
        seq: r.seq,
        at: r.at,
        text: `read the meeting ${quote(String(p.title ?? ""))}${p.date ? ` (${p.date})` : ""} (${p.source}): ${p.commitments} commitment(s), ${p.mine} the person's; ${p.decisions} decision(s); ${p.questions} open question(s)`,
      });
    } else if (r.kind === "time_due") {
      const what = p.phase === "overdue" ? "is overdue" : p.phase === "due_soon" ? "is due within a day" : "is due for review";
      items.push({ seq: r.seq, at: r.at, text: `${p.ref} ${what}: ${quote(String(p.text ?? ""), 120)}` });
    } else if (r.kind === "ingest_failed") {
      items.push({ seq: r.seq, at: r.at, text: `couldn't read ${p.source ?? p.file}: ${first(String(p.why ?? ""), 160)}` });
    } else if (r.kind === "secret_exposed") {
      items.push({
        seq: r.seq,
        at: r.at,
        text: `${p.name} showed up in ${r.ticket ?? "an agent"}'s output, so it's in that agent's transcript: the person should rotate it (radar secret set ${p.name})`,
      });
    } else if (r.kind === "deps_failed") {
      items.push({
        seq: r.seq,
        at: r.at,
        text: `the dependency install for ${r.ticket ?? "a ticket"} failed in ${p.slot}: ${first(String(p.why ?? ""), 200)}`,
      });
    } else if (r.kind === "tool_denied" && r.actor.startsWith("agent:worker-")) {
      const k = r.ticket ?? r.actor;
      const d = denied.get(k) ?? { n: 0, last: "", seq: r.seq, at: r.at };
      denied.set(k, { n: d.n + 1, last: first(String(p.what ?? ""), 100), seq: r.seq, at: r.at });
    }
  }
  for (const [k, d] of denied)
    if (d.n >= 2)
      items.push({
        seq: d.seq,
        at: d.at,
        text: `the guardrails refused ${d.n} commands from ${k}'s worker (latest: ${d.last}); it may be stuck`,
      });
  const kindAt = new Map(rows.map((r) => [r.seq, r.kind]));
  for (const i of items) i.kind = kindAt.get(i.seq);
  items.sort((a, b) => a.seq - b.seq);
  return { items, last: rows.at(-1)?.seq ?? after };
}

/** The one short line typed into the lead's tab to wake it: how many updates wait, and where they are. Never the
 *  updates themselves: a long line can be taken as a paste and its Enter lost. */
export function nudgeText(items: LeadItem[]): string {
  return `[conductor] ${items.length === 1 ? "1 update" : `${items.length} updates`} waiting: radar events`;
}

/** What's waiting for the lead, as one `[news]` block (empty when nothing is), and the cursor moves past it: it's
 *  delivered. `when` says where it lands: with the person's message, or at the end of the lead's turn. */
export function leadNews(db: Db, when: "message" | "turn-end", askLeadMs = DEFAULT_CONFIG.askLeadMs): string {
  const { items, last } = leadEvents(db, leadCursor(db), askLeadMs);
  if (last) setCursor(db, last);
  if (!items.length) return "";
  const lead =
    when === "message"
      ? "Since you last looked (from the event log, not the person; act on what needs you after answering them)"
      : "Came in while you worked (from the event log, not the person; handle what needs you, then reply with exactly — and nothing else: the person reads the board, not a summary)";
  return `[news] ${lead}:\n${items.map((i) => `- ${local(i.at, "time")} ${i.text}`).join("\n")}`;
}

/** For the lead's prompt hook: what's waiting, delivered with the person's message. */
export const leadBriefing = (db: Db) => leadNews(db, "message");

/** How far the waker has woken the lead; separate from the lead's own cursor, which moves when it reads the news. */
const WOKEN = "lead-woken";

export class LeadWaker {
  private lastNudge = 0;
  private readonly state = new DeliverState();
  private readonly c: { db: Db; cfg: Pick<Config, "leadWake" | "leadWakeEveryMs"> & Partial<Pick<Config, "askLeadMs">>; log: Logger };
  private readonly io: LeadIO;
  private readonly pause: ((ms: number) => Promise<void>) | undefined;
  /** How long news waits (for the lead's turn to end, or the person's message) before the waker types. */
  static readonly WAIT_MS = 30_000;
  constructor(
    c: { db: Db; cfg: Pick<Config, "leadWake" | "leadWakeEveryMs"> & Partial<Pick<Config, "askLeadMs">>; log: Logger },
    io: LeadIO,
    o: { pause?: (ms: number) => Promise<void> } = {},
  ) {
    this.c = c;
    this.io = io;
    this.pause = o.pause;
  }

  /** Called every conductor tick. Returns the line it sent, once the lead's turn started on it. */
  async tick(now = nowMs()): Promise<string | null> {
    if (this.c.cfg.leadWake !== "watch") return null;
    const { items, last } = leadEvents(this.c.db, leadCursor(this.c.db), this.c.cfg.askLeadMs);
    if (!items.length) {
      if (last) setCursor(this.c.db, last); // nothing for the lead in what happened: move past it
      return null;
    }
    const woken = cursors.get(this.c.db, WOKEN)?.seq ?? 0;
    const fresh = items.filter((i) => i.seq > woken && !i.quiet);
    if (!fresh.length) return null;
    if (listenerAlive(this.c.db, now)) return null; // the lead's own listener delivers it
    if (now - (fresh[0] as LeadItem).at < LeadWaker.WAIT_MS) return null;
    if (now - this.lastNudge < this.c.cfg.leadWakeEveryMs) return null;
    const text = nudgeText(items);
    const d = await deliverToLead(this.io, text, {
      db: this.c.db,
      actor: "conductor",
      via: "wake",
      harness: currentLeadHarness(this.c.db),
      state: this.state,
      ...(this.pause ? { pause: this.pause } : {}),
    });
    if (d.outcome === "failed") this.c.log.warn("lead.wake_failed", `couldn't wake the lead: ${d.why}`);
    if (d.outcome !== "delivered") return null;
    cursors.advance(this.c.db, WOKEN, last);
    this.lastNudge = now;
    this.c.log.info("lead.woken", `woke the lead: ${items.length} update(s) waiting${d.retried ? " (Enter twice)" : ""}`);
    return text;
  }
}

/** `radar events`: what's new for the lead since it last looked, marked read unless `peek`. With `wait`, it waits
 *  (beating the listener's heartbeat, so the waker stays out of the lead's tab meanwhile) until something comes or
 *  `until` passes; with `kinds` (only these) or `skip` (any but these), only news of a chosen kind ends the wait. What
 *  it returns is all the news, of every kind, so nothing chosen against is lost. */
export async function takeNews(
  db: Db,
  askLeadMs: number,
  o: { wait: boolean; peek: boolean; until: number | null; kinds?: string[] | null; skip?: string[] | null },
): Promise<LeadItem[]> {
  const wakes = (i: LeadItem) => (!o.kinds?.length || o.kinds.includes(i.kind ?? "")) && !o.skip?.includes(i.kind ?? "");
  for (;;) {
    const { items, last } = leadEvents(db, leadCursor(db), askLeadMs);
    if (items.some(wakes) || !o.wait || (o.until && nowMs() > o.until)) {
      if (!o.peek && last) setCursor(db, last);
      if (o.wait) beatListener(db, 0);
      return items;
    }
    beatListener(db, nowMs()); // the conductor's waker stays out of the lead's tab while this is waiting
    await new Promise((r) => setTimeout(r, 2_000));
  }
}
