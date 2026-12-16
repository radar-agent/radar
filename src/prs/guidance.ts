// A PR's round guidance: what the lead or the person writes for its rounds (`radar pr round --brief`, a brief accepted
// with a step-back, text written into a round ticket's brief), kept as its own record (`round_guidance`), apart from
// Radar's read of the PR. A round's brief is the guidance still waiting, then the read between markers: writing the
// read afresh never drops guidance. A round a model runs and hands back uses up what was waiting when it ran; a script
// role's round, or a run that failed, leaves it waiting for the next round a model runs (src/prs/rounds.ts).
import { type Actor, type Db, event } from "../data/db.ts";
import { lastBriefEdit } from "../data/queries/prs.ts";
import * as guidance from "../data/tables/round-guidance.ts";
import { unwrapProse } from "../lib/prose.ts";
import { nowMs } from "../lib/time.ts";

export type Guidance = guidance.RoundGuidanceRow;

const READ_OPEN = "<!-- radar:round -->";
const READ_CLOSE = "<!-- /radar:round -->";
const REFERENCE = "Radar's latest read of the PR, for reference only: the brief above sets this round's scope.";

/** The guidance on `pr` no round has used yet, oldest first. */
export const pendingGuidance = (db: Db, pr: string): Guidance[] => guidance.list(db, { pr, ended_at: null }, { order: [["id", "asc"]] });

/** Records guidance for `pr`'s next round a model runs. `scope: false`: a note of Radar's own, which leaves its read
 *  as the round's scope. */
export function addGuidance(
  db: Db,
  actor: Actor,
  pr: string,
  text: string,
  o: { scope?: boolean; ticket?: string | null } = {},
): Guidance | null {
  const t = unwrapProse(text).trim();
  if (!t) return null;
  const id = guidance.insert(db, { pr, text: t, by: actor, at: nowMs(), scope: o.scope === false ? 0 : 1 });
  event(db, actor, "pr_guidance", o.ticket ?? null, { pr, id, chars: t.length });
  return guidance.get(db, id) ?? null;
}

/** A model's round on `pr` handed back: the guidance waiting is used, by `run` (`<ticket>#<epoch>`). */
export function useGuidance(db: Db, actor: Actor, pr: string, ticket: string, run: string, now = nowMs()): number {
  const waiting = pendingGuidance(db, pr);
  for (const g of waiting) guidance.patch(db, g.id, { ended_at: now, ended_how: "used", ended_by: run });
  if (waiting.length) event(db, actor, "pr_guidance_used", ticket, { pr, ids: waiting.map((g) => g.id), run });
  return waiting.length;
}

/** A round brief's parts: the text outside Radar's read, and the read itself (without its reference line). */
export function splitBrief(brief: string): { outside: string; read: string | null } {
  const a = brief.indexOf(READ_OPEN);
  const b = brief.indexOf(READ_CLOSE);
  if (a < 0 || b < a) return { outside: brief, read: null };
  let read = brief.slice(a + READ_OPEN.length, b).trim();
  if (read.startsWith(REFERENCE)) read = read.slice(REFERENCE.length).trim();
  return { outside: `${brief.slice(0, a)}\n\n${brief.slice(b + READ_CLOSE.length)}`, read };
}

/** A PR round's brief written afresh from `current` (the ticket's brief now): its waiting guidance, then Radar's read
 *  (`read`, or the one `current` has). Text outside the read that isn't guidance already was written in by hand: it's
 *  recorded as guidance, by whoever last edited the brief. Waiting guidance the last edit of the brief took out is
 *  withdrawn; used guidance drops out. `add`: new guidance, recorded after that. */
export function roundBrief(
  db: Db,
  actor: Actor,
  o: { pr: string; ticket: string | null; current: string; read: string | null; add?: { text: string; by: Actor } },
): string {
  const parts = splitBrief(o.current);
  let rest = unwrapProse(parts.outside);
  const edit = o.ticket ? lastBriefEdit(db, o.ticket) : null;
  const before = edit?.old ? unwrapProse(edit.old) : "";
  for (const g of guidance.list(db, { pr: o.pr }, { order: [["id", "desc"]] })) {
    const at = rest.indexOf(g.text);
    if (at >= 0) rest = `${rest.slice(0, at)}\n\n${rest.slice(at + g.text.length)}`;
    else if (g.ended_at === null && edit && before.includes(g.text)) {
      guidance.patch(db, g.id, { ended_at: nowMs(), ended_how: "withdrawn", ended_by: edit.actor });
      event(db, edit.actor, "pr_guidance_withdrawn", o.ticket, { pr: o.pr, id: g.id });
    }
  }
  const written = rest.replace(/\n{3,}/g, "\n\n").trim();
  if (written) addGuidance(db, edit?.actor ?? actor, o.pr, written, { ticket: o.ticket });
  if (o.add) addGuidance(db, o.add.by, o.pr, o.add.text, { ticket: o.ticket });
  const waiting = pendingGuidance(db, o.pr);
  const read = o.read ?? parts.read;
  const scoped = waiting.some((g) => g.scope === 1);
  const block = read ? `${READ_OPEN}\n${scoped ? `${REFERENCE}\n\n` : ""}${read}\n${READ_CLOSE}` : "";
  return [...waiting.map((g) => g.text), block].filter(Boolean).join("\n\n");
}
