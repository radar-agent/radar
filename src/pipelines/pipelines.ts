// What a source outside Radar (a service's poll, an upload) hands what it finds to: the meeting pipeline and the
// inbound one. Both are filled by modules (src/lib/modules.ts); without one, what's found is dropped, which the
// caller can tell from `taken: false`. Each is idempotent: the same text twice is stored once.
import type { Db } from "../data/db.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { point } from "../lib/modules.ts";

/** A message or conversation that came in through a service (Slack, Intercom), handed to `inbound`. */
export type Inbound = {
  service: string;
  /** Its id in the service (a channel and timestamp, a conversation and its last part), so it's stored once. */
  key: string;
  from: { id: string; name: string /** the person Radar works for */; person: boolean };
  /** Where it was said, for people: "#support", "a DM to Radar", "a conversation with Dana (Acme)". */
  where: string;
  link?: string | null;
  text: string;
  at: number;
  /** Said to Radar (a DM, a mention, a reply in Radar's thread): the lead hears it at once. Otherwise only the triage
   *  pass reads it. */
  toRadar: boolean;
  /** How the lead answers it: the command, without its text (`radar slack reply <link> --body <file>`). */
  reply?: string | null;
  /** message: someone's words in a channel or DM; conversation: a customer's conversation with the team. */
  kind?: "message" | "conversation";
  /** Someone's data that must stay out of training (a customer's words): only configurations known not to train on
   *  what they're sent read it. The service redacts contact details before handing it in. */
  private?: boolean;
  meta?: Record<string, unknown>;
};

export type Pipelines = {
  /** A meeting's notes or transcript, for the meeting pipeline (commitments, decisions, what was learned). */
  meeting: (m: { text: string; name: string; title: string; meta: Record<string, unknown> }) => { duplicate: boolean };
  /** A message or conversation: news for the lead when it's said to Radar, otherwise read by the triage pass. */
  inbound: (m: Inbound) => { duplicate: boolean };
};

export type PipeCtx = { db: Db; home: Home; cfg: Config; log: Logger };

/** Pipelines modules provide, for a context. */
export const PIPELINES = point<(c: PipeCtx) => Partial<Pipelines>>("pipelines");

/** The pipelines for a context: each from the module that provides it, else one that takes nothing. */
export function pipelinesFor(c: PipeCtx): Pipelines & { taken: (k: keyof Pipelines) => boolean } {
  const have = Object.assign({}, ...PIPELINES.list().map((f) => f(c))) as Partial<Pipelines>;
  return {
    meeting: have.meeting ?? (() => ({ duplicate: false })),
    inbound: have.inbound ?? (() => ({ duplicate: false })),
    taken: (k) => Boolean(have[k]),
  };
}
