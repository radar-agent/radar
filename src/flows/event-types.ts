// Radar's own events as typed events (EVENT_TYPES), read from its log: tickets filed and moved, PRs opened and closed,
// questions answered, workflows' signals and ends, and git hosts' webhooks. Each is about a ticket (its subject) unless
// it says otherwise.

import { type TObject, Type } from "typebox";
import type { Db } from "../data/db.ts";
import type { EventRow } from "../data/tables/events.ts";
import * as ticketsTable from "../data/tables/tickets.ts";
import type { EventType } from "../nodes/events.ts";

const S = (description: string) => Type.String({ description });

/** A ticket's fields every ticket event carries. */
const TICKET = {
  ticket: S("its ticket's id"),
  title: S("its ticket's title"),
  labels: Type.Array(Type.String(), { description: "its ticket's labels" }),
  repo: S("its ticket's repo, or empty"),
  stream: S("the workstream it's in by choice, or empty"),
  status: S("its ticket's status now"),
  by: S("who did it: human:<user>, agent:<role>, radar"),
};

function ticketData(db: Db, e: EventRow): Record<string, unknown> | null {
  const t = e.ticket ? ticketsTable.get(db, e.ticket) : undefined;
  if (!t) return null;
  return {
    ticket: t.id,
    title: String(e.payload.title ?? t.title),
    labels: t.labels,
    repo: t.repo ?? "",
    stream: t.stream ?? "",
    status: t.status,
    by: e.actor,
  };
}

const str = (v: unknown) => (v === undefined || v === null ? "" : String(v));

function ticketType(
  type: string,
  about: string,
  kind: string,
  extra: TObject["properties"],
  more: (e: EventRow) => Record<string, unknown> | null,
): EventType {
  return {
    type,
    about,
    from: [kind],
    data: Type.Object({ ...TICKET, ...extra }),
    map(db, e) {
      const base = ticketData(db, e);
      const own = more(e);
      return base && own ? { subject: base.ticket as string, data: { ...base, ...own } } : null;
    },
  };
}

export const RADAR_EVENT_TYPES: EventType[] = [
  ticketType(
    "radar.ticket.created",
    "a ticket was filed",
    "created",
    { priority: Type.Number({ description: "0 (most urgent) to 4" }) },
    (e) => ({
      priority: Number(e.payload.priority ?? 2),
    }),
  ),
  ticketType(
    "radar.ticket.status",
    "a ticket moved from one status to another",
    "status",
    { from: S("the status it left"), to: S("the status it moved to"), reason: S("why, as whoever moved it said") },
    (e) => ({ from: str(e.payload.from), to: str(e.payload.to), reason: str(e.payload.reason) }),
  ),
  ticketType(
    "radar.ticket.done",
    "a ticket's work is done (it moved to done)",
    "status",
    { reason: S("why, as whoever moved it said") },
    (e) => (e.payload.to === "done" ? { reason: str(e.payload.reason) } : null),
  ),
  ticketType(
    "radar.ticket.landed",
    "a ticket's work was put on its base without a PR",
    "landed",
    { branch: S("the branch it was on") },
    (e) => ({ branch: str(e.payload.branch) }),
  ),
  ticketType(
    "radar.pr.opened",
    "a ticket's pull request was opened",
    "pr_created",
    {
      pr: S("owner/repo#number"),
      url: S("its link"),
      branch: S("its branch"),
      base: S("the branch it merges into"),
      draft: Type.Boolean(),
    },
    (e) => ({
      pr: str(e.payload.pr),
      url: str(e.payload.url),
      branch: str(e.payload.branch),
      base: str(e.payload.base),
      draft: e.payload.draft === true,
    }),
  ),
  ticketType(
    "radar.pr.closed",
    "a ticket's pull request was merged or closed",
    "pr_closed",
    { pr: S("owner/repo#number"), url: S("its link"), merged: Type.Boolean({ description: "it was merged, not closed" }) },
    (e) => ({ pr: str(e.payload.pr), url: str(e.payload.url), merged: e.payload.state === "MERGED" }),
  ),
  {
    type: "radar.ask.answered",
    about: "a question in the inbox was answered",
    from: ["answered"],
    data: Type.Object({
      ask: S("the question's id"),
      choice: S("the option chosen, or empty"),
      answer: S("what was said"),
      ticket: S("its ticket, or empty"),
      by: S("who answered"),
    }),
    map: (_db, e) => ({
      subject: str(e.payload.ask),
      data: { ask: str(e.payload.ask), choice: str(e.payload.choice), answer: str(e.payload.answer), ticket: e.ticket ?? "", by: e.actor },
    }),
  },
  {
    type: "radar.flow.signal",
    about: "a workflow's core/emit node signalled",
    from: ["flow_signal"],
    data: Type.Object({
      signal: S("its name"),
      flow: S("the workflow that signalled"),
      run: S("its run"),
      data: Type.Record(Type.String(), Type.Unknown(), { description: "the values it carried" }),
    }),
    map: (_db, e) => ({
      subject: str(e.payload.signal),
      data: {
        signal: str(e.payload.signal),
        flow: str(e.payload.flow),
        run: str(e.payload.run),
        data: (e.payload.data as Record<string, unknown>) ?? {},
      },
    }),
  },
  {
    type: "radar.flow.ended",
    about: "a workflow's run reached an end",
    from: ["flow_ended"],
    data: Type.Object({ flow: S("the workflow"), run: S("the run"), title: S("the run's title"), end: S("the end it reached") }),
    map: (_db, e) => ({
      subject: str(e.payload.run),
      data: { flow: str(e.payload.flow), run: str(e.payload.run), title: str(e.payload.title), end: str(e.payload.exit) },
    }),
  },
  {
    type: "forge.hook",
    about:
      "a git host sent a webhook with a valid signature: a push, a pull request, a review, a check (only what it's about, never its contents)",
    from: ["forge_hook"],
    data: Type.Object({
      host: S("the git host: github.com, git.example.com"),
      event: S("the host's name for it: push, pull_request, pull_request_review, check_run"),
      repo: S("the repo it's about (owner/name), or empty"),
    }),
    map: (_db, e) => ({
      subject: str(e.payload.repo) || str(e.payload.host),
      data: { host: str(e.payload.host), event: str(e.payload.event), repo: str(e.payload.repo) },
    }),
  },
];
