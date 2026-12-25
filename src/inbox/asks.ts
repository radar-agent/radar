// Asks: the questions Radar's agents can't decide themselves. Each one carries why it needs an answer, the options with
// what each costs and risks, a recommendation, and where the full story is. Answered with an option, the
// recommendation, or in words.
//
// They go up a chain, so as few as possible reach you: a worker's ask (any agent's but the lead's) goes to the lead
// first (`for_whom` "lead"), which knows the brief, the code, your rules and your decisions, and answers it, or passes it
// on to you (`escalateAsk`) when it really is your call. One the lead hasn't handled within `askLeadMs` goes on to you
// by itself (the conductor, each tick), so a busy lead never holds work up. The lead's own asks, and Radar's (a PR
// review to post), are yours from the start, except Radar's that the lead can settle (`for`: a PR finding that
// survived two rounds). The lead answers only its own; yours are only yours.
// The answer goes where the question came from: appended to the ticket's handoff, so the next worker starts with your
// decision. A ticket whose worker stopped to ask (outcome "asked") goes back on the queue by itself once its last ask is
// answered or withdrawn. Any other ticket stays where it is: what runs is the lead's call, and the lead hears the answer.

import { type Actor, type Db, event, tx } from "../data/db.ts";
import { askedTicketsAnswered, openAskLike, openAsksAbout } from "../data/queries/asks.ts";
import * as asks from "../data/tables/asks.ts";
import * as prItems from "../data/tables/pr-items.ts";
import * as prs from "../data/tables/prs.ts";
import type { Forge } from "../forge/forge.ts";
import { forgeFor } from "../forge/router.ts";
import { liftHold } from "../harness/holds.ts";
import { loadConfig } from "../lib/config.ts";
import { defaultHome, type Home } from "../lib/home.ts";
import { newId } from "../lib/ids.ts";
import { unwrapProse } from "../lib/prose.ts";
import { nowMs } from "../lib/time.ts";
import { recheck } from "../machines/health.ts";
import { isRef, MemoryError } from "../memory/notes.ts";
import { index } from "../memory/search.ts";
import { postDraft } from "../prs/review-draft.ts";
import { GRANT_REF, readGrantRef, setRole } from "../roles/edit.ts";
import { resumeStream } from "../tasks/autonomy.ts";
import { getStream } from "../tasks/streams.ts";
import { canQueue, getTicket, isLead, patchTicket, setStatus } from "../tasks/tickets.ts";

export type Option = asks.AskRow["options"][number];

/** An ask's context ref for a connection that lost its login (`connection-login:<harness/connection>`): yes lifts its
 *  hold. */
export const CONNECTION_LOGIN_REF = "connection-login:";
/** An ask's context ref for a machine that can't ready a repo's checkouts (`machine-setup:<machine>|<repo>`): yes
 *  rechecks it, so work goes there again now. */
export const MACHINE_SETUP_REF = "machine-setup:";
export type Ask = asks.AskRow;

export function getAsk(db: Db, id: string): Ask | null {
  return asks.get(db, id) ?? null;
}

export function listAsks(db: Db, o: { status?: string; ticket?: string; for?: "lead" | "person" } = {}): Ask[] {
  return asks.list(
    db,
    { status: (o.status || undefined) as Ask["status"] | undefined, for_whom: o.for || undefined, ticket: o.ticket || undefined },
    { order: [["created_at", "asc"]] },
  );
}

export type NewAsk = {
  id?: string;
  ticket?: string | null;
  question: string;
  why?: string;
  options?: Option[];
  recommend?: number | null;
  context?: string[];
  /** Who it goes to first, when not by who's asking (firstStop): Radar's own questions that the lead can settle, such
   *  as a PR finding that survived two rounds, go to the lead, and on to the person after askLeadMs. */
  for?: Ask["for_whom"];
  /** The subject this ask replaces older asks about (`review-draft:<pr>`): an open ask whose context has the ref
   *  `<subject>` or `<subject>|…` (the same subject at an older state, such as an earlier head) is withdrawn as
   *  superseded, so at most one ask about it is open. Its own refs should be `<subject>|<state>`. */
  supersedes?: string;
};

const LEAD = "agent:lead";
const isAgent = (actor: Actor) => String(actor).startsWith("agent:");
/** Who an ask goes to first: an agent's goes to the lead; the lead's, Radar's and yours to you. */
const firstStop = (actor: Actor): Ask["for_whom"] => (isAgent(actor) && actor !== LEAD ? "lead" : "person");

/** Parses "choice | cost | risk" (cost and risk optional), as typed on the command line. */
export function parseOption(s: string): Option {
  const [choice = "", cost, risk] = s.split("|").map((x) => x.trim());
  return { choice, ...(cost ? { cost } : {}), ...(risk ? { risk } : {}) };
}

/** Files an ask. One with the same question as an ask still open on the same ticket isn't filed again: that ask is
 *  returned. */
export function createAsk(db: Db, actor: Actor, a: NewAsk): Ask {
  if (!a.question?.trim()) throw new MemoryError("an ask needs a question");
  // The same question still open is this ask, unless it replaces older asks about its subject (those it supersedes).
  const waiting = a.ticket && !a.supersedes ? openAskLike(db, a.ticket, a.question.trim()) : undefined;
  if (waiting) return getAsk(db, waiting.id) as Ask;
  const options = a.options ?? [];
  if (options.some((o) => !o.choice?.trim())) throw new MemoryError("every option needs a choice");
  if (options.length > 9) throw new MemoryError("at most 9 options (one per digit)");
  if (a.recommend !== undefined && a.recommend !== null && (a.recommend < 0 || a.recommend >= options.length))
    throw new MemoryError(`recommend is an option number, 1 to ${options.length}`);
  if (a.ticket && !getTicket(db, a.ticket)) throw new MemoryError(`no ticket ${a.ticket}`);
  for (const ref of a.context ?? [])
    if (!isRef(ref) && !ref.startsWith("/")) throw new MemoryError(`context ${ref}: a ref (kind:id), a URL or an absolute path`);
  const to = a.for ?? firstStop(actor);
  return tx(db, () => {
    const id = a.id ?? newId("ask", (x) => Boolean(getAsk(db, x)));
    const older = a.supersedes ? openAsksAbout(db, a.supersedes) : [];
    asks.insert(db, {
      id,
      ticket: a.ticket ?? null,
      question: a.question.trim(),
      why: a.why ?? "",
      options,
      recommend: a.recommend ?? null,
      context: a.context ?? [],
      asked_by: actor,
      created_at: nowMs(),
      for_whom: to,
    });
    index(db, "ask", `ask:${id}`, a.question, [a.why ?? "", ...options.map((o) => o.choice)].join("\n"));
    event(db, actor, "asked", a.ticket ?? null, { ask: id, question: a.question, for: to });
    for (const old of older) withdrawAsk(db, actor, old, `superseded by ${id}`);
    return getAsk(db, id) as Ask;
  });
}

/** An answer as its ticket's handoff has it. */
const answerNote = (by: string, question: string, answer: string | null) =>
  `${by.replace(/^human:/, "").replace(/ via .*$/, "")} answered "${question}": ${answer ?? ""}`;

/** The answers in a ticket's handoff now, oldest first. A run that ends without handing back leaves them for the next
 *  one: the handoff that says how it ended carries them on. */
export function answersCarried(db: Db, ticket: string): string[] {
  const handoff = getTicket(db, ticket)?.handoff ?? "";
  return listAsks(db, { ticket, status: "answered" })
    .sort((a, b) => (a.answered_at ?? 0) - (b.answered_at ?? 0))
    .map((a) => unwrapProse(answerNote(a.answered_by ?? "", a.question, a.answer)))
    .filter((note) => handoff.includes(note));
}

/** Answers an ask: with option `choice` (0-based), the recommendation, or your own words. The answer is appended to the
 * ticket's handoff; a ticket that was waiting on it, and on nothing else, goes back on the queue (`requeueAnswered`). */
export function answerAsk(
  db: Db,
  actor: Actor,
  id: string,
  a: { choice?: number; recommended?: boolean; text?: string },
  deps: { gh?: Forge; home?: Home } = {},
): Ask {
  const ask = getAsk(db, id);
  if (!ask) throw new MemoryError(`no ask ${id}`);
  if (ask.status !== "open") throw new MemoryError(`${id} is already ${ask.status}`);
  if (isAgent(actor) && actor !== LEAD)
    throw new MemoryError("asks are answered by your lead (today, Radar) or the person: hand yours back with radar done, or ask your lead");
  if (actor === LEAD && ask.for_whom === "person")
    throw new MemoryError(`${id} is in the person's inbox: theirs to answer (withdraw it if it no longer needs them)`);
  // At autonomy 1 the lead's batch waits for the person's own yes: the lead answering it, even in their session, would
  // be the lead approving its own work.
  if (isLead(actor) && ask.context.some((r) => r.startsWith("stream-batch:")))
    throw new MemoryError(
      `${id} asks the person to start a batch you queued (autonomy 1): theirs to answer, in their inbox or with radar answer`,
    );
  // What a role may do is the person's to grant: the lead answering for them would be granting its own request.
  if ((isAgent(actor) || / via /.test(actor)) && ask.context.some((r) => r.startsWith(GRANT_REF)))
    throw new MemoryError(`${id} asks the person to widen what a role may do: theirs to answer, in their inbox or with radar answer`);
  let choice: number | null = null;
  let answer: string;
  if (a.recommended) {
    if (ask.recommend === null) throw new MemoryError(`${id} has no recommendation`);
    choice = ask.recommend;
  } else if (a.choice !== undefined) {
    if (a.choice < 0 || a.choice >= ask.options.length) throw new MemoryError(`${id} has options 1 to ${ask.options.length}`);
    choice = a.choice;
  }
  if (choice !== null) answer = (ask.options[choice] as Option).choice + (a.text?.trim() ? `. ${a.text.trim()}` : "");
  else if (a.text?.trim()) answer = a.text.trim();
  else throw new MemoryError("answer with an option, the recommendation, or your own words");
  // A review posts before the ask counts as answered: if the forge refuses it, the ask stays open to try again.
  for (const ref of ask.context)
    if (ref.startsWith("review-draft:") && choice === 0)
      postDraft(
        { db, gh: deps.gh ?? forgeFor({ db, home: defaultHome(), cfg: loadConfig(defaultHome()) }) },
        actor,
        ...(ref.slice("review-draft:".length).split("|") as [string, string?]),
      );
  // A grant applies before the ask counts as answered: a role that no longer loads keeps the ask open.
  for (const ref of ask.context)
    if (ref.startsWith(GRANT_REF) && choice === 0) {
      const g = readGrantRef(ref);
      setRole(db, deps.home ?? defaultHome(), actor, g.role, g.patch);
    }
  tx(db, () => {
    asks.patch(db, id, { status: "answered", answer, choice, answered_by: actor, answered_at: nowMs() });
    event(db, actor, "answered", ask.ticket, { ask: id, choice, answer });
  });
  if (ask.ticket) {
    const t = getTicket(db, ask.ticket);
    if (t) {
      patchTicket(db, actor, t.id, { handoff: [t.handoff, answerNote(actor, ask.question, answer)].filter(Boolean).join("\n\n") });
    }
  }
  // Asks about pull requests act on the answer directly.
  for (const ref of ask.context) {
    if (ref.startsWith("pr-escalation:") && choice === 0) {
      // "Try once more", chosen: that finding gets one more round (any guidance is in the ticket's handoff), read
      // afresh. An answer in words alone is the lead's to act on (close the PR, re-brief, leave it).
      const [pr, item] = ref.slice("pr-escalation:".length).split("|") as [string, string | undefined];
      // A ref with no `|item` names no finding: reset none (an undefined key would widen this to every item on the PR).
      if (item !== undefined) prItems.patch(db, { pr, item }, { rounds: 0, disposition: null });
      prs.patch(db, pr, { fingerprint: null });
    }
    // Asks the conductor files at autonomy 1 (src/tasks/drive.ts): the answer acts.
    if (ref.startsWith("stream-batch:")) {
      // The batch the lead queued: yes starts it; anything else leaves it for the lead (who hears the answer).
      const ids = (ref.split("|")[1] ?? "").split(",").filter(Boolean);
      for (const id of ids)
        if (getTicket(db, id))
          event(db, actor, choice === 0 ? "batch_approved" : "batch_declined", id, {
            ask: ask.id,
            stream: ref.slice("stream-batch:".length).split("|")[0],
          });
    }
    if (ref.startsWith("drive-queue:") && choice === 0) {
      const id = ref.slice("drive-queue:".length);
      if (getTicket(db, id)?.status === "backlog") setStatus(db, actor, id, "todo", { reason: `${ask.id}: the person said to queue it` });
    }
    if (ref.startsWith(CONNECTION_LOGIN_REF) && choice === 0)
      liftHold(db, actor, ref.slice(CONNECTION_LOGIN_REF.length), "the person logged in");
    if (ref.startsWith(MACHINE_SETUP_REF) && choice === 0) {
      const [machine = "", repo] = ref.slice(MACHINE_SETUP_REF.length).split("|");
      recheck(db, actor, machine, repo);
    }
    if (ref.startsWith("drive-resume:") && choice === 0) {
      const s = getStream(db, ref.slice("drive-resume:".length));
      if (s && s.held_since !== null) resumeStream(db, actor, s.name);
    }
  }
  if (ask.ticket) requeueAnswered(db, canQueue(actor) ? actor : "conductor", ask.ticket);
  return getAsk(db, id) as Ask;
}

/** Tickets whose worker stopped to ask (in review, outcome "asked") and have no ask left open: back on the queue, with
 * the answers in their handoff. Run on every answer and withdrawal, and by the conductor each tick, so a ticket can't
 * be left waiting on an answer that's already in. Returns the tickets it queued. */
export function requeueAnswered(db: Db, actor: Actor, ticket?: string): string[] {
  const ids = askedTicketsAnswered(db, ticket);
  for (const id of ids) {
    // Moving off review clears the "asked" outcome (a trigger on tickets: migration 36), so it can't fire twice.
    patchTicket(db, actor, id, { status: "todo" });
    event(db, actor, "answers_in", id, {});
  }
  return ids;
}

/** Passes an ask from the lead on to the person: it's their call, or the lead didn't get to it in time (the conductor,
 * `escalateStale`). `why` says which, and what the lead already knows, so they don't start from scratch. */
export function escalateAsk(db: Db, actor: Actor, id: string, why: string, o: { recommend?: number | null } = {}): Ask {
  const ask = getAsk(db, id);
  if (!ask) throw new MemoryError(`no ask ${id}`);
  if (ask.status !== "open") throw new MemoryError(`${id} is already ${ask.status}`);
  if (ask.for_whom === "person") throw new MemoryError(`${id} is already in the person's inbox`);
  if (isAgent(actor) && actor !== LEAD) throw new MemoryError("only the lead passes an ask on to the person");
  if (!why.trim()) throw new MemoryError("say why it's the person's call (--why \"…\"): it's the first thing they read");
  if (o.recommend != null && (o.recommend < 0 || o.recommend >= ask.options.length))
    throw new MemoryError(`recommend is an option number, 1 to ${ask.options.length}`);
  asks.escalate(db, id, nowMs(), why.trim(), o.recommend ?? null);
  event(db, actor, "ask_escalated", ask.ticket, { ask: id, why: why.trim() });
  return getAsk(db, id) as Ask;
}

/** Asks the lead hasn't handled within `waitMs` go on to the person (0: at once). The conductor runs it each tick. */
export function escalateStale(db: Db, waitMs: number, now = nowMs()): string[] {
  const stale = asks.staleForLead(db, now - waitMs);
  const mins = Math.round(waitMs / 60_000);
  for (const { id } of stale)
    escalateAsk(
      db,
      "conductor",
      id,
      waitMs ? `The lead didn't answer it within ${mins} minute${mins === 1 ? "" : "s"}.` : "Asks go straight to you (askLeadMs is 0).",
    );
  return stale.map((r) => r.id);
}

export function withdrawAsk(db: Db, actor: Actor, id: string, why = ""): Ask {
  const ask = getAsk(db, id);
  if (!ask) throw new MemoryError(`no ask ${id}`);
  if (ask.status !== "open") throw new MemoryError(`${id} is already ${ask.status}`);
  asks.patch(db, id, { status: "withdrawn", answer: why || null, answered_by: actor, answered_at: nowMs() });
  event(db, actor, "ask_withdrawn", ask.ticket, { ask: id, why });
  if (ask.ticket) requeueAnswered(db, canQueue(actor) ? actor : "conductor", ask.ticket);
  return getAsk(db, id) as Ask;
}
