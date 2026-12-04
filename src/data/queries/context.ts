// Reads shaped for the context compiler (src/context/compile.ts) and the briefing it shares counts with.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";

export const IdTitle = Type.Object({ id: Type.String(), title: Type.String() });
export type IdTitle = Static<typeof IdTitle>;

export const VoiceCard = Type.Object({
  traits: Type.Optional(Type.Array(Type.String())),
  do: Type.Optional(Type.Array(Type.String())),
  dont: Type.Optional(Type.Array(Type.String())),
});
export type VoiceCard = Static<typeof VoiceCard>;

/** A voice's card, parsed, or undefined when there's no such voice. */
export function voiceCard(db: Db, name: string): VoiceCard | undefined {
  const r = stmt(db, "SELECT card FROM voices WHERE name = ?").get(name) as { card: string } | undefined;
  return r ? (JSON.parse(r.card) as VoiceCard) : undefined;
}

/** How many tickets are in each status. */
export const ticketStatusCounts = (db: Db): { status: string; n: number }[] =>
  stmt(db, "SELECT status, COUNT(*) AS n FROM tickets GROUP BY status").all() as { status: string; n: number }[];

/** Tickets parked in backlog after failing. */
export const countParked = (db: Db): number =>
  (stmt(db, "SELECT COUNT(*) AS n FROM tickets WHERE status = 'backlog' AND last_error IS NOT NULL").get() as { n: number }).n;

/** The five most recently updated active notes, leaving out the orientation ones (people, org, team, goals). */
export const recentNotes = (db: Db): IdTitle[] =>
  stmt(
    db,
    "SELECT id, title FROM notes WHERE status = 'active' AND kind NOT IN ('person','org','team','goals') ORDER BY updated_at DESC LIMIT 5",
  ).all() as IdTitle[];

/** The four latest journal entries. */
export const latestDecisions = (db: Db): IdTitle[] =>
  stmt(db, "SELECT id, title FROM journal ORDER BY date DESC LIMIT 4").all() as IdTitle[];

/** Every repo's name, sorted. */
export const repoNames = (db: Db): string[] =>
  (stmt(db, "SELECT name FROM repos ORDER BY name").all() as { name: string }[]).map((r) => r.name);

/** When the lead job last ran (the end of the person's last conversation with it). */
export const lastJobAt = (db: Db, job: string): number | null =>
  (stmt(db, "SELECT MAX(at) AS at FROM job_runs WHERE job = ?").get(job) as { at: number | null }).at;
