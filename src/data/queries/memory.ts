// Reads shaped for memory (src/memory/): rules and the departures recorded against them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";

export const RuleStanding = Type.Object({ id: Type.String(), statement: Type.String(), status: Type.String() });
export type RuleStanding = Static<typeof RuleStanding>;

/** A rule's id, statement and status (departRule returns the first two as they are). */
export const ruleStanding = (db: Db, id: string): RuleStanding | undefined =>
  stmt(db, "SELECT id, statement, status FROM rules WHERE id = ?").get(id) as RuleStanding | undefined;

export const Departed = Type.Object({ rule: Type.String(), n: Type.Integer(), statement: Type.String() });
export type Departed = Static<typeof Departed>;

/** Rules departed from at least `min` times since `since`, most often first. */
export const oftenDeparted = (db: Db, since: number, min: number): Departed[] =>
  stmt(
    db,
    `SELECT json_extract(e.payload, '$.rule') AS rule, COUNT(*) AS n, r.statement FROM events e JOIN rules r ON r.id = json_extract(e.payload, '$.rule')
     WHERE e.kind = 'rule_departed' AND e.at > ? GROUP BY rule HAVING n >= ? ORDER BY n DESC`,
  ).all(since, min) as Departed[];
