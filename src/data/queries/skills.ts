// Queries for src/context/skills.ts: skills loaded on demand (`skill_loaded` events) and the starts that could have
// loaded one (each compile's `skills` section in run_context), to measure how often each skill is used.

import { type Db, stmt } from "../db.ts";

/** Skill loads since `since`, by skill and role: how many, by how many distinct agents (a ticket's run, or a role's
 *  session when there's no ticket), and the latest. */
export function skillLoads(db: Db, since: number): { skill: string; role: string; loads: number; agents: number; last: number }[] {
  return stmt(
    db,
    `SELECT json_extract(payload, '$.skill') AS skill, COALESCE(json_extract(payload, '$.role'), '') AS role, COUNT(*) AS loads,
       COUNT(DISTINCT COALESCE(ticket, actor)) AS agents, MAX(at) AS last
     FROM events WHERE kind = 'skill_loaded' AND at >= ? GROUP BY skill, role ORDER BY loads DESC`,
  ).all(since) as { skill: string; role: string; loads: number; agents: number; last: number }[];
}

/** How many times each role started (a run, or a lead's session) since `since`: each start compiles one skills section. */
export function roleStarts(db: Db, since: number): { role: string; starts: number }[] {
  return stmt(
    db,
    `SELECT role, COUNT(DISTINCT COALESCE(ticket, '') || ':' || COALESCE(epoch, '') || ':' || at) AS starts
     FROM run_context WHERE section = 'skills' AND role IS NOT NULL AND at >= ? GROUP BY role`,
  ).all(since) as { role: string; starts: number }[];
}

/** Who last created each skill (`skill_changed` with `created`): the actor that wrote its first version. */
export function skillCreators(db: Db): { skill: string; actor: string }[] {
  return stmt(
    db,
    `SELECT json_extract(payload, '$.skill') AS skill, actor FROM events
     WHERE kind = 'skill_changed' AND json_extract(payload, '$.created') = 1
       AND seq = (SELECT MAX(e2.seq) FROM events e2 WHERE e2.kind = 'skill_changed' AND json_extract(e2.payload, '$.created') = 1
                  AND json_extract(e2.payload, '$.skill') = json_extract(events.payload, '$.skill'))`,
  ).all() as { skill: string; actor: string }[];
}
