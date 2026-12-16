// Google Calendar: the person's calendars and events (listed or searched), events on their own calendar, invitations
// (Google emails the guests, so an invitation is a send the person approves), deleting events, and finding times
// everyone named is free.
import { iso, local, localZone, nowMs, parseWhen } from "../../lib/time.ts";
import { type Action, type ActionArgs, flagOf, needFlag, type Outgoing, ServiceError } from "../service.ts";
import { CALENDAR, gapi } from "./api.ts";

type When = { dateTime?: string; date?: string };
type Event = {
  id: string;
  summary?: string;
  start: When;
  end: When;
  location?: string;
  htmlLink?: string;
  hangoutLink?: string;
  attendees?: { email: string; responseStatus?: string; self?: boolean }[];
  organizer?: { email?: string; self?: boolean };
};

const msOf = (s: string) => Temporal.Instant.from(s).epochMilliseconds;
const calId = (a: ActionArgs) => encodeURIComponent(flagOf(a, "calendar") ?? "primary");
const at = (v: string, what: string): number => {
  const ms = parseWhen(v, what);
  if (ms === null) throw new ServiceError(`${what}: give a time`);
  return ms;
};
const whenText = (w: When) => (w.dateTime ? local(msOf(w.dateTime), "datetime") : `${w.date} (all day)`);
const eventLine = (e: Event) =>
  `${whenText(e.start)}  ${e.summary ?? "(no title)"}${
    e.attendees?.length
      ? `  with ${e.attendees
          .filter((x) => !x.self)
          .map((x) => x.email)
          .join(", ")}`
      : ""
  }  [${e.id}]`;

/** An event's start and end from --start and --end (or --minutes, 30 by default); --date alone makes it all day. */
function span(a: ActionArgs): { start: When; end: When } {
  const date = flagOf(a, "date");
  if (date && !flagOf(a, "start")) {
    const d = Temporal.PlainDate.from(date);
    return { start: { date: d.toString() }, end: { date: d.add({ days: 1 }).toString() } };
  }
  const start = at(needFlag(a, "start"), "--start");
  const end = flagOf(a, "end") ? at(flagOf(a, "end") as string, "--end") : start + Number(flagOf(a, "minutes") ?? 30) * 60_000;
  if (end <= start) throw new ServiceError("--end is before --start");
  return { start: { dateTime: iso(start) }, end: { dateTime: iso(end) } };
}

const eventBody = (a: ActionArgs, guests: string[]) => ({
  summary: needFlag(a, "title"),
  ...span(a),
  ...(flagOf(a, "where") ? { location: flagOf(a, "where") } : {}),
  ...(flagOf(a, "notes") ? { description: flagOf(a, "notes") } : {}),
  ...(guests.length ? { attendees: guests.map((email) => ({ email })) } : {}),
  ...(a.flags.has("meet")
    ? { conferenceData: { createRequest: { requestId: `radar-${nowMs()}`, conferenceSolutionKey: { type: "hangoutsMeet" } } } }
    : {}),
});

const guestsOf = (a: ActionArgs) =>
  (a.flags.get("with") ?? [])
    .flatMap((v) => v.split(","))
    .map((s) => s.trim())
    .filter(Boolean);

/** Free stretches of `minutes` between `from` and `to`, inside 9:00–17:00 on weekdays (local time), given busy ones. */
export function freeSlots(busy: { start: number; end: number }[], from: number, to: number, minutes: number, max = 8): number[] {
  const len = minutes * 60_000;
  const step = 15 * 60_000;
  const out: number[] = [];
  const zone = localZone();
  for (let t = Math.ceil(from / step) * step; t + len <= to && out.length < max; t += step) {
    const z = Temporal.Instant.fromEpochMilliseconds(t).toZonedDateTimeISO(zone);
    const endZ = Temporal.Instant.fromEpochMilliseconds(t + len).toZonedDateTimeISO(zone);
    if (z.dayOfWeek > 5 || z.hour < 9 || endZ.hour * 60 + endZ.minute > 17 * 60 || endZ.day !== z.day) continue;
    if (busy.some((b) => b.start < t + len && b.end > t)) continue;
    out.push(t);
    t += len - step;
  }
  return out;
}

export const calendarActions: Action[] = [
  {
    verb: "calendars",
    access: "read",
    help: "radar google calendars            the calendars the person can see, with their ids",
    async run(c) {
      const j = await gapi<{ items?: { id: string; summary?: string; accessRole?: string; primary?: boolean }[] }>(
        c,
        "Google Calendar",
        `${CALENDAR}/users/me/calendarList`,
      );
      return (j.items ?? []).map((x) => `${x.summary ?? x.id}${x.primary ? " (primary)" : ""}  ${x.accessRole ?? ""}  ${x.id}`).join("\n");
    },
  },
  {
    verb: "events",
    text: { flags: ["search"] },
    access: "read",
    help: 'radar google events [--from <date>] [--to <date>] [--search "<words>"] [--calendar <id>]   events (the next 7 days by default)',
    async run(c, a) {
      const from = flagOf(a, "from") ? at(flagOf(a, "from") as string, "--from") : nowMs();
      const to = flagOf(a, "to") ? at(flagOf(a, "to") as string, "--to") : from + 7 * 86_400_000;
      const j = await gapi<{ items?: Event[] }>(c, "Google Calendar", `${CALENDAR}/calendars/${calId(a)}/events`, {
        query: { timeMin: iso(from), timeMax: iso(to), singleEvents: true, orderBy: "startTime", maxResults: 100, q: flagOf(a, "search") },
      });
      return (j.items ?? []).map(eventLine).join("\n") || "no events";
    },
  },
  {
    verb: "event",
    text: { flags: ["where", "notes"] },
    access: "write",
    help: [
      'radar google event --title "<t>" --start <when> [--end <when> | --minutes 30 | --date <day>] [--where "…"] [--notes "…"] [--meet]',
      "                                   an event on the person's own calendar, with no guests (for guests: radar google invite)",
    ],
    async run(c, a) {
      if (a.flags.has("with")) throw new ServiceError("an event with guests emails them: radar google invite … --with <emails>");
      const e = await gapi<Event>(c, "Google Calendar", `${CALENDAR}/calendars/${calId(a)}/events`, {
        query: { conferenceDataVersion: a.flags.has("meet") ? 1 : undefined },
        body: eventBody(a, []),
      });
      return `${eventLine(e)}\n${e.htmlLink ?? ""}${e.hangoutLink ? `\nMeet: ${e.hangoutLink}` : ""}`;
    },
  },
  {
    verb: "invite",
    text: { flags: ["where", "notes"] },
    access: "write",
    help: 'radar google invite --with <emails> --title "<t>" --start <when> [--end <when> | --minutes 30] [--where "…"] [--notes "…"] [--meet]   Google emails each guest',
    send: {
      audience: "others",
      async compose(_c, a) {
        const guests = guestsOf(a);
        if (!guests.length) throw new ServiceError("--with <email>[,<email>…]: who's invited");
        const body = eventBody(a, guests);
        const start = body.start.dateTime ? local(msOf(body.start.dateTime)) : `${body.start.date} (all day)`;
        return {
          target: `an invitation to ${guests.join(", ")}: ${body.summary}, ${start}`,
          text: (body as { description?: string }).description ?? "",
          payload: { calendar: flagOf(a, "calendar") ?? "primary", event: body, meet: a.flags.has("meet") },
          why: flagOf(a, "why") ?? null,
        };
      },
      async deliver(c, o: Outgoing) {
        const p = o.payload as { calendar: string; event: Record<string, unknown>; meet: boolean };
        const e = await gapi<Event>(c, "Google Calendar", `${CALENDAR}/calendars/${encodeURIComponent(p.calendar)}/events`, {
          query: { sendUpdates: "all", conferenceDataVersion: p.meet ? 1 : undefined },
          body: { ...p.event, ...(o.text ? { description: o.text } : {}) },
        });
        return e.htmlLink ?? e.id;
      },
    },
  },
  {
    verb: "event-delete",
    access: "write",
    help: "radar google event-delete <event id> [--calendar <id>]   remove it (guests aren't emailed)",
    async run(c, a) {
      const id = a.pos[0];
      if (!id) throw new ServiceError("radar google event-delete <event id> (radar google events shows them)");
      await gapi(c, "Google Calendar", `${CALENDAR}/calendars/${calId(a)}/events/${encodeURIComponent(id)}`, {
        method: "DELETE",
        query: { sendUpdates: "none" },
      });
      return `deleted ${id}`;
    },
  },
  {
    verb: "free",
    access: "read",
    help: "radar google free [--with <emails>] [--from <date>] [--to <date>] [--minutes 30]   times the person (and those named) are all free, weekdays 9–17",
    async run(c, a) {
      const from = flagOf(a, "from") ? at(flagOf(a, "from") as string, "--from") : nowMs();
      const to = flagOf(a, "to") ? at(flagOf(a, "to") as string, "--to") : from + 5 * 86_400_000;
      const who = ["primary", ...guestsOf(a)];
      const j = await gapi<{ calendars?: Record<string, { busy?: { start: string; end: string }[]; errors?: unknown[] }> }>(
        c,
        "Google Calendar",
        `${CALENDAR}/freeBusy`,
        { body: { timeMin: iso(from), timeMax: iso(to), items: who.map((id) => ({ id })) } },
      );
      const unknown = Object.entries(j.calendars ?? {})
        .filter(([, x]) => x.errors?.length)
        .map(([id]) => id);
      const busy = Object.values(j.calendars ?? {}).flatMap((x) => (x.busy ?? []).map((b) => ({ start: msOf(b.start), end: msOf(b.end) })));
      const slots = freeSlots(busy, from, to, Number(flagOf(a, "minutes") ?? 30));
      return [
        ...(slots.length ? slots.map((t) => local(t)) : ["no free time in that window"]),
        ...(unknown.length ? [`(couldn't see ${unknown.join(", ")}'s calendar: they're counted as free)`] : []),
      ].join("\n");
    },
  },
];
