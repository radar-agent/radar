// Typing into the lead's tab. Every line Radar's code sends into the lead's pane goes through one function,
// deliverToLead: the conductor's wakes (src/lead/wake.ts), the first message of each lead session and the carry-over
// after a switch (src/lead/sessions.ts), and the person's messages from the web UI (src/lead/chat.ts). Typing into an
// agent's TUI fails quietly (a swallowed Enter leaves the text unsent), so every delivery is confirmed.
//
// What it does, on each look at the tab (one per caller's tick):
//   - waits while the lead works, or its tab waits on an answer only the person gives there (blocked), or Herdr can't
//     say what it's doing (unknown; a session's own start passes allowUnknown, as it knows its agent is there);
//   - waits until the input box has been empty, and the screen unchanged, for two looks in a row, so the person isn't
//     mid-typing;
//   - never types into a box holding the person's own text, however long it sits there: that's deferred, and whatever
//     the text carried still reaches the lead by the hooks (the news cursor isn't moved);
//   - Radar's own text left in the box (a delivery whose Enter was lost, `[conductor] …`, `[radar] …`) is sent: Enter
//     again. To everything else it's a draft;
//   - one line goes as text and Enter in one call where the multiplexer can (`herdr pane run`); several lines go as a
//     paste, and Enter once the box shows it. The adapter of the harness in the tab says which key sends and how to
//     read its input box (`tui`), never its name;
//   - it confirms the turn started (the agent goes to working, or the line shows above an empty box), presses the
//     submit key once more if not, and only then calls it delivered;
//   - each delivery is an event, `lead_message` with its outcome (delivered, deferred, failed). Waiting isn't recorded.
// Several processes type into the tab (the conductor, `radar lead`, the web UI): a short lock row keeps them from
// typing at once.

import { type Db, event } from "../data/db.ts";
import { leadDeliveries } from "../data/queries/lead.ts";
import * as cursors from "../data/tables/cursors.ts";
import * as jobRuns from "../data/tables/job-runs.ts";
import type { TuiSpec } from "../harness/harness.ts";
import { plainScreen, promptBox } from "../harness/kit.ts";
import { adapterOf } from "../harness/registry.ts";
import { nowMs } from "../lib/time.ts";
import { leadAsked } from "./pulse.ts";

export type LeadPane = { id: string; agentStatus: string };

/** How Radar reaches the lead's tab: Herdr in production (src/herdr/wake-io.ts), a fake in tests. */
export interface LeadIO {
  leadPane(): Promise<LeadPane | null>;
  /** What the tab shows, with its styling (SGR escapes): the harness's `tui` tells its own faint text from what was typed. */
  screen(paneId: string): Promise<string>;
  /** Types text into the input box without sending it (several lines go as one bracketed paste). */
  type(paneId: string, text: string): Promise<void>;
  /** Presses keys, in Herdr's names (`enter`). */
  keys(paneId: string, keys: string[]): Promise<void>;
  /** Types one line and Enter in one call, where the multiplexer can (`herdr pane run`). */
  run?(paneId: string, line: string): Promise<void>;
}

/** Text Radar's own code types starts with one of these tags. */
export const OWN_TAG = /^\[(?:conductor|radar)\]/;

export type Delivery =
  | { outcome: "delivered"; pane: string; retried: boolean }
  /** Not yet: look again on the next tick. */
  | { outcome: "waiting"; why: string }
  /** The person's own text is in the box: not typed. */
  | { outcome: "deferred"; why: string }
  | { outcome: "failed"; why: string };

/** What a sender remembers between its looks at the tab. One per sender. */
export class DeliverState {
  input: string | null = null;
  screen: string | null = null;
  /** Looks in a row with the box empty and the screen unchanged. */
  steady = 0;
  /** The draft a deferral was last recorded for (recorded once, not every tick). */
  deferred: string | null = null;
}

export type DeliverOpts = {
  db: Db;
  /** Whose words: `conductor` for a wake, `radar` for a session's first message, the person for the web UI's. */
  actor: string;
  /** What it is, for the event. */
  via: "wake" | "first" | "switch" | "ui";
  /** The harness in the tab, whose adapter reads its screen (null: the kit's prompt box). */
  harness: string | null;
  state: DeliverState;
  /** An id it answers to (the web UI's message). */
  ref?: string;
  /** Type while Herdr can't say what the tab is doing (a session's own first message: its agent is there). */
  allowUnknown?: boolean;
  /** Extra looks within this call, `pause(800)` apart, when the tab is only settling (the web UI's send). */
  settle?: number;
  /** How the confirmation waits (tests pass one that doesn't). */
  pause?: (ms: number) => Promise<void>;
};

/** Looks for the turn to start after Enter, `CONFIRM_MS` apart. */
const CONFIRM_LOOKS = 5;
const CONFIRM_MS = 1_000;
/** Looks in a row the box must be empty and the screen still. */
const STEADY = 2;
const LOCK = "lead-typing";
const LOCK_MS = 30_000;
const SETTLING = "waiting for the tab to hold still with an empty input box";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const flat = (s: string) => s.replace(/\s+/g, " ").trim();

/** The input box and submit key of `harness`'s TUI, from its adapter; the kit's prompt box when it's unknown. */
export const tuiOf = (harness: string | null): TuiSpec => (harness ? adapterOf(harness)?.tui : undefined) ?? promptBox();

/** Something is typed in the input box (the person's draft, a menu waiting for a choice, or Radar's own text that
 *  didn't go in: to anyone but deliverToLead, that's a draft too). */
export const hasDraft = (screen: string, tui: TuiSpec = promptBox()) => {
  const i = tui.input(screen);
  return i !== null && i !== "";
};

/** The harness the lead runs on now: what `radar lead` recorded as it started the session (src/lead/sessions.ts). */
export function currentLeadHarness(db: Db): string | null {
  const r = jobRuns.find(db, { job: "lead-started" }, { order: [["at", "desc"]] });
  try {
    return r ? ((JSON.parse(r.note as string) as { harness?: string }).harness ?? null) : null;
  } catch {
    return null;
  }
}

/** What Radar typed into the lead's tab in the last hour: one of these left in the box is Radar's own, stuck. */
const ownTexts = (db: Db) => new Set(leadDeliveries(db, nowMs() - 3_600_000).map((r) => r.p.text ?? ""));

/** How many times the start of `text` shows on the screen. A line went in when it shows more often than it did
 *  before it was typed, so the same line from an earlier delivery, still in the history, proves nothing. */
const shown = (screen: string, text: string) => {
  const head = flat(text.split("\n").find((l) => l.trim()) ?? "").slice(0, 40);
  return head === "" ? 0 : flat(plainScreen(screen)).split(head).length - 1;
};

/** One look at the lead's tab, and the delivery of `text` when the tab is ready for it. Call it again (next tick)
 *  while it says `waiting`. */
export async function deliverToLead(io: LeadIO, text: string, o: DeliverOpts): Promise<Delivery> {
  for (let i = 0; ; i++) {
    const r = await attempt(io, text, o);
    if (r.outcome !== "waiting" || r.why !== SETTLING || i >= (o.settle ?? 0)) return r;
    await (o.pause ?? sleep)(800);
  }
}

async function attempt(io: LeadIO, text: string, o: DeliverOpts): Promise<Delivery> {
  const st = o.state;
  const tui = tuiOf(o.harness);
  const wait = (why: string): Delivery => ({ outcome: "waiting", why });
  const record = (outcome: "delivered" | "deferred" | "failed", extra: Record<string, unknown> = {}) => {
    // A line that went in is a message the lead should answer (src/lead/pulse.ts), whether or not its prompt hook fires.
    if (outcome === "delivered") leadAsked(o.db, nowMs());
    event(o.db, o.actor, "lead_message", null, { outcome, via: o.via, text, ...(o.ref ? { ref: o.ref } : {}), ...extra });
  };
  const pane = await io.leadPane();
  if (!pane) return wait("no lead tab is open");
  // The box is watched whatever the agent is doing: two looks in a row empty and still, wherever they fell.
  const styled = await io.screen(pane.id);
  const input = tui.input(styled);
  const screen = plainScreen(styled);
  const prev = { input: st.input, screen: st.screen };
  st.input = input;
  st.screen = screen;
  st.steady = input === "" ? (prev.input === "" && prev.screen === screen ? st.steady + 1 : 1) : 0;
  const status = pane.agentStatus;
  if (status === "working") return wait("the lead is working");
  if (status === "blocked") return wait("the lead's tab waits on an answer only the person gives there");
  if (status !== "idle" && status !== "done" && !(o.allowUnknown && status === "unknown")) return wait(`the lead's tab is ${status}`);
  if (input === null) return wait("no input box shows in the lead's tab");
  if (input !== "") {
    // Radar's own text, left in the box by a delivery whose Enter was lost: send it.
    if (input === text || (OWN_TAG.test(input) && ownTexts(o.db).has(input))) return sendStuck(io, tui, pane.id, input, text, o, record);
    if (input !== prev.input) return wait("the person is typing in the lead's tab");
    // The person's draft, holding still: never typed over. What `text` carried reaches the lead by its hooks.
    if (st.deferred !== input) {
      st.deferred = input;
      record("deferred", { pane: pane.id, why: "the person's unsent text is in the input box" });
    }
    return { outcome: "deferred", why: "the person's unsent text is in the lead's input box" };
  }
  st.deferred = null;
  if (st.steady < STEADY) return wait(SETTLING);
  if (nowMs() - (cursors.get(o.db, LOCK)?.seq ?? 0) < LOCK_MS) return wait("another of Radar's messages is going into the tab");
  cursors.set(o.db, LOCK, nowMs());
  try {
    const before = shown(screen, text);
    if (!text.includes("\n") && io.run && tui.submit === "enter") await io.run(pane.id, text);
    else {
      await io.type(pane.id, text);
      if (!(await shows(io, tui, pane.id, o))) {
        record("failed", { pane: pane.id, why: "what was typed never showed in the input box" });
        return { outcome: "failed", why: "what was typed never showed in the lead's input box" };
      }
      await io.keys(pane.id, [tui.submit]);
    }
    return await confirmed(io, tui, pane.id, text, before, o, record);
  } catch (e) {
    record("failed", { pane: pane.id, why: (e as Error).message });
    return { outcome: "failed", why: (e as Error).message };
  } finally {
    cursors.set(o.db, LOCK, 0);
    st.steady = 0;
    st.screen = null;
  }
}

/** Whether what was typed shows in the input box yet (a paste may show as a placeholder: anything there counts). */
async function shows(io: LeadIO, tui: TuiSpec, pane: string, o: DeliverOpts): Promise<boolean> {
  for (let i = 0; i < CONFIRM_LOOKS; i++) {
    await (o.pause ?? sleep)(300);
    if (hasDraft(await io.screen(pane), tui)) return true;
  }
  return false;
}

/** Whether the turn started: the agent went to working, or the line shows above an empty box more often than the
 *  `before` times it showed already. */
async function started(io: LeadIO, tui: TuiSpec, pane: string, text: string, before: number, o: DeliverOpts): Promise<boolean> {
  for (let i = 0; i < CONFIRM_LOOKS; i++) {
    await (o.pause ?? sleep)(CONFIRM_MS);
    const p = await io.leadPane();
    if (p?.agentStatus === "working") return true;
    const screen = await io.screen(pane);
    if (!hasDraft(screen, tui) && shown(screen, text) > before) return true;
  }
  return false;
}

/** After the text went in: confirmed, or Enter once more and confirmed, or failed. */
async function confirmed(
  io: LeadIO,
  tui: TuiSpec,
  pane: string,
  text: string,
  before: number,
  o: DeliverOpts,
  record: (outcome: "delivered" | "failed", extra?: Record<string, unknown>) => void,
): Promise<Delivery> {
  let retried = false;
  let ok = await started(io, tui, pane, text, before, o);
  // Enter on a box with nothing typed in it can send the harness's own suggestion as if the person wrote it.
  if (!ok && !hasDraft(await io.screen(pane), tui)) {
    record("failed", { pane, why: "what was typed never showed in the input box" });
    return { outcome: "failed", why: "what was typed never showed in the lead's input box" };
  }
  if (!ok) {
    retried = true;
    await io.keys(pane, [tui.submit]);
    ok = await started(io, tui, pane, text, before, o);
  }
  if (!ok) {
    record("failed", { pane, why: "the turn didn't start, after Enter twice" });
    return { outcome: "failed", why: "the lead's turn didn't start, after Enter twice" };
  }
  record("delivered", { pane, ...(retried ? { retried } : {}) });
  return { outcome: "delivered", pane, retried };
}

/** Radar's own text left in the box: Enter again. When it's `text` itself, that's this delivery; an older one of
 *  Radar's goes in first, and `text` follows on a later look. */
async function sendStuck(
  io: LeadIO,
  tui: TuiSpec,
  pane: string,
  stuck: string,
  text: string,
  o: DeliverOpts,
  record: (outcome: "delivered" | "deferred" | "failed", extra?: Record<string, unknown>) => void,
): Promise<Delivery> {
  if (nowMs() - (cursors.get(o.db, LOCK)?.seq ?? 0) < LOCK_MS)
    return { outcome: "waiting", why: "another of Radar's messages is going in" };
  cursors.set(o.db, LOCK, nowMs());
  try {
    // The stuck line shows in the box itself: once sent it shows above instead, as often as it showed in all.
    const before = shown(await io.screen(pane), stuck) - 1;
    await io.keys(pane, [tui.submit]);
    const ok = await started(io, tui, pane, stuck, before, o);
    if (stuck === text) {
      if (ok) record("delivered", { pane, retried: true, stuck: true });
      else record("failed", { pane, why: "it's stuck in the input box: Enter didn't send it" });
      return ok
        ? { outcome: "delivered", pane, retried: true }
        : { outcome: "failed", why: "Radar's text is stuck in the lead's input box: Enter didn't send it" };
    }
    event(o.db, o.actor, "lead_message", null, {
      outcome: ok ? "delivered" : "failed",
      via: "stuck",
      text: stuck,
      pane,
      ...(ok ? {} : { why: "it's stuck in the input box: Enter didn't send it" }),
    });
    return ok
      ? { outcome: "waiting", why: "an earlier message of Radar's was stuck in the box: sent now" }
      : { outcome: "failed", why: "an earlier message of Radar's is stuck in the lead's input box" };
  } finally {
    cursors.set(o.db, LOCK, 0);
    o.state.steady = 0;
    o.state.screen = null;
  }
}
