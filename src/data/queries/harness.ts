// Queries for models and connections (src/harness/catalog.ts, src/harness/models-view.ts): spending by connection, and
// each configuration's scorecard from the usage log and the review gate.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { Nullable } from "../table.ts";

/** What a connection has spent since `since`, by Radar's own usage log. */
export const spentSince = (db: Db, connection: string, since: number): number =>
  (
    stmt(db, "SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM usage WHERE at >= ? AND connection = ?").get(since, connection) as {
      usd: number;
    }
  ).usd;

export const ConfigUsageRow = Type.Object({ config: Type.String(), runs: Type.Integer(), usd: Type.Number(), ms: Nullable(Type.Number()) });
export type ConfigUsageRow = Static<typeof ConfigUsageRow>;

/** Runs, cost and average duration per configuration since `since`. */
export const usageByConfig = (db: Db, since: number): ConfigUsageRow[] =>
  stmt(
    db,
    "SELECT config, COUNT(*) AS runs, COALESCE(SUM(cost_usd), 0) AS usd, AVG(ms) AS ms FROM usage WHERE at >= ? AND config IS NOT NULL GROUP BY config",
  ).all(since) as ConfigUsageRow[];

export const FirstReviewRow = Type.Object({ route: Type.String(), reviewed: Type.Integer(), passed: Nullable(Type.Integer()) });
export type FirstReviewRow = Static<typeof FirstReviewRow>;

/** Tickets reviewed and how many passed their first review, by the route of their first run started since `since`. */
export const firstReviewsByRoute = (db: Db, since: number): FirstReviewRow[] =>
  stmt(
    db,
    `SELECT w.route AS route, COUNT(*) AS reviewed, SUM(first.status = 'pass') AS passed FROM workers w
     JOIN (SELECT ticket, status FROM review_runs rr WHERE at = (SELECT MIN(at) FROM review_runs x WHERE x.ticket = rr.ticket)) first ON first.ticket = w.ticket
     WHERE w.started_at >= ? AND w.route IS NOT NULL AND w.epoch = (SELECT MIN(epoch) FROM workers y WHERE y.ticket = w.ticket AND y.route IS NOT NULL)
     GROUP BY w.route`,
  ).all(since) as FirstReviewRow[];

export const RouteUsageRow = Type.Object({ route: Type.String(), runs: Type.Integer(), usd: Type.Number() });
export type RouteUsageRow = Static<typeof RouteUsageRow>;

/** The 20 routes that cost most since `since` (after, not at), with their run counts. */
export const topRoutesByCost = (db: Db, since: number): RouteUsageRow[] =>
  stmt(
    db,
    "SELECT COALESCE(config, harness || ':' || COALESCE(model, '')) AS route, COUNT(*) AS runs, ROUND(SUM(cost_usd), 2) AS usd FROM usage WHERE at > ? GROUP BY 1 ORDER BY usd DESC LIMIT 20",
  ).all(since) as RouteUsageRow[];
