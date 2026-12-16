// Triggers: what starts a flow's run by itself, read on each conductor pass. A schedule falls due as plugins' jobs do
// (src/lib/schedule.ts), counting from when Radar first read it, so a new trigger never fires for the time before, and
// a schedule missed while Radar was off fires once, not once per missed time; it skips while its last run is still
// going. An event trigger reads Radar's event log from where it last read (so one event starts at most one run), and
// starts a run for each event of its kind that matches its `where`. Events of tickets a flow filed don't trigger, so a
// flow's own work can't start runs in a loop; past `max` runs a day a trigger waits, and the lead hears it once a day.
// A trigger's runs are started as whoever saved the version holding it: the lead's under the same autonomy as its own.
import { type Actor, type Db, event } from "../data/db.ts";
import type { EventRow } from "../data/tables/events.ts";
import * as ticketsTable from "../data/tables/tickets.ts";
import { nextDue } from "../lib/schedule.ts";
import { local, nowMs } from "../lib/time.ts";
import * as runs from "./data/flow-runs.ts";
import * as steps from "./data/flow-steps.ts";
import * as triggers from "./data/flow-triggers.ts";
import { startRun } from "./engine.ts";
import { type Flow, FlowError, listFlows, TRIGGER_MAX, type Trigger } from "./flows.ts";
import { render, type TemplateContext } from "./template.ts";

const DAY = 86_400_000;
/** The key a trigger's runs carry: `<flow>#<n>`, n counted from 1. */
export const triggerKey = (flow: string, i: number) => `${flow}#${i + 1}`;

/** What an event offers a trigger: its payload, its actor and ticket, and for a ticket's event the ticket's labels,
 *  repo and title. */
export function eventFields(db: Db, e: EventRow): Record<string, unknown> {
  const t = e.ticket ? ticketsTable.get(db, e.ticket) : undefined;
  return {
    ...e.payload,
    actor: e.actor,
    ticket: e.ticket ?? "",
    ...(t ? { labels: t.labels, repo: t.repo ?? "", title: e.payload.title ?? t.title, status: t.status } : {}),
  };
}

/** A trigger in words: `every 7d`, `cron 0 9 * * 1`, `created where labels = report`. */
export function triggerText(t: Trigger): string {
  if (t.schedule)
    return t.schedule.cron
      ? `cron ${t.schedule.cron}`
      : [t.schedule.every && `every ${t.schedule.every}`, t.schedule.at && `at ${t.schedule.at}`].filter(Boolean).join(" ");
  const where = Object.entries(t.where ?? {}).map(([k, v]) => (Array.isArray(v) ? `${k} in ${v.join(" | ")}` : `${k} = ${v}`));
  return `${t.event}${where.length ? ` where ${where.join(", ")}` : ""}`;
}

/** Whether `fields` has what `where` asks: each named field equal to one of its values (`~` makes a value a regex); a
 *  list field matches when any of its items does. */
export function matches(where: Trigger["where"], fields: Record<string, unknown>): boolean {
  for (const [k, want] of Object.entries(where ?? {})) {
    const have = fields[k];
    const items = (Array.isArray(have) ? have : [have]).map((x) => (x === undefined || x === null ? "" : String(x)));
    const wants = Array.isArray(want) ? want : [want];
    const one = (w: string) =>
      w.startsWith("~") ? ((re: RegExp) => items.some((x) => re.test(x)))(new RegExp(w.slice(1))) : items.includes(w);
    if (!wants.some(one)) return false;
  }
  return true;
}

/** Starts one run for a trigger, unless it has started its most today; returns the run's id, or null. */
function fire(db: Db, f: Flow, i: number, tr: Trigger, ctx: TemplateContext): string | null {
  const key = triggerKey(f.name, i);
  const now = nowMs();
  const max = tr.max ?? TRIGGER_MAX;
  if (runs.startedBy(db, key, now - DAY) >= max) {
    if (!triggers.limitedSince(db, key, now - DAY))
      event(db, "conductor", "flow_trigger_limited", null, { flow: f.name, trigger: key, max });
    return null;
  }
  const r = (t: string | undefined) => (t === undefined ? { text: undefined, missing: [] as string[] } : render(t, ctx));
  const title = r(tr.title);
  const brief = r(tr.brief);
  const repo = r(tr.repo);
  const stream = r(tr.stream);
  const input = Object.entries(tr.input ?? {}).map(([k, v]) => [k, render(v, ctx)] as const);
  const missing = [...title.missing, ...brief.missing, ...repo.missing, ...stream.missing, ...input.flatMap(([, v]) => v.missing)];
  if (missing.length) {
    event(db, "conductor", "flow_trigger_skipped", null, {
      flow: f.name,
      trigger: key,
      why: `${[...new Set(missing)].join(", ")} not in the event`,
    });
    return null;
  }
  try {
    const run = startRun(db, f.by as Actor, f.name, {
      title: title.text ?? "",
      ...(brief.text ? { brief: brief.text } : {}),
      ...(repo.text ? { repo: repo.text } : {}),
      ...(stream.text ? { stream: stream.text } : {}),
      input: Object.fromEntries(input.map(([k, v]) => [k, v.text])),
      trigger: key,
    });
    return run.id;
  } catch (e) {
    event(db, "conductor", "flow_trigger_skipped", null, { flow: f.name, trigger: key, why: (e as Error).message });
    if (!(e instanceof FlowError)) throw e;
    return null;
  }
}

/** Reads every flow's triggers and starts the runs that are due; returns their ids. */
export function fireTriggers(db: Db): string[] {
  const started: string[] = [];
  const now = nowMs();
  for (const f of listFlows(db)) {
    (f.body.triggers ?? []).forEach((tr, i) => {
      const row = triggers.get(db, f.name, i);
      if (!row) {
        triggers.insert(db, { flow: f.name, trigger: i, first_seen: now, last_seq: triggers.lastSeq(db), last_due: null });
        return;
      }
      const day = local(now, "date");
      if (tr.schedule) {
        const anchor = row.last_due ?? row.first_seen;
        const due = nextDue(tr.schedule, anchor, anchor);
        if (due === null || due > now) return;
        triggers.patch(db, f.name, i, { last_due: now });
        if (runs.triggerRunning(db, triggerKey(f.name, i))) {
          event(db, "conductor", "flow_trigger_skipped", null, {
            flow: f.name,
            trigger: triggerKey(f.name, i),
            why: "its last run is still going",
          });
          return;
        }
        const id = fire(db, f, i, tr, { now: day, event: { at: now } });
        if (id) started.push(id);
        return;
      }
      let last = row.last_seq;
      for (const e of triggers.eventsAfter(db, tr.event as string, row.last_seq)) {
        last = e.seq;
        if (e.ticket && steps.ofTicket(db, e.ticket)) continue;
        const fields = eventFields(db, e);
        if (!matches(tr.where, fields)) continue;
        const id = fire(db, f, i, tr, { now: day, event: fields });
        if (id) started.push(id);
      }
      if (last !== row.last_seq) triggers.patch(db, f.name, i, { last_seq: last });
    });
  }
  return started;
}

/** Each trigger of a flow, with when it last fired and, for a schedule, when it's next due. */
export function triggersOf(db: Db, f: Flow): { key: string; trigger: Trigger; next: number | null; today: number }[] {
  const now = nowMs();
  return (f.body.triggers ?? []).map((tr, i) => {
    const row = triggers.get(db, f.name, i);
    const anchor = row?.last_due ?? row?.first_seen ?? now;
    return {
      key: triggerKey(f.name, i),
      trigger: tr,
      next: tr.schedule ? nextDue(tr.schedule, anchor, anchor) : null,
      today: runs.startedBy(db, triggerKey(f.name, i), now - DAY),
    };
  });
}
