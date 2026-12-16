// What a command runs with: Radar's home, its config, the database, a logger, and who is acting. Opened by the
// dispatcher (src/cli/dispatch.ts) before a command that declares a `context` runs; a command that declares none opens
// what it needs itself.
import { userInfo } from "node:os";
import { type Db, openDb } from "../data/db.ts";
import { type Config, loadConfig } from "../lib/config.ts";
import { defaultHome, ensureHome, type Home } from "../lib/home.ts";
import { createLogger, type Level, type Logger } from "../lib/log.ts";
import { setTimeZone } from "../lib/time.ts";
import type { PoolCtx } from "../pool/pool.ts";

export type Ctx = { home: Home; cfg: Config; db: Db; log: Logger; actor: string };

/** Who a command acts as. A worker on a ticket, or an agent running unattended in a role, is an agent. A person at the
 * keyboard is human. So is an attended role (the lead, the interviewer) acting on what the person just confirmed in
 * front of it: recorded as `human:<you> via <role>`, so the provenance is honest and your confirmed rulings count as yours. */
export function actorOf(env: NodeJS.ProcessEnv, user = userInfo().username): string {
  if (env.RADAR_EPOCH && env.RADAR_TICKET) return `agent:worker-${env.RADAR_TICKET}`;
  const role = env.RADAR_ROLE;
  if (role && ATTENDED_ROLES.includes(role)) return `human:${user} via ${role}`;
  if (role) return `agent:${role}`;
  return `human:${user}`;
}
const ATTENDED_ROLES = ["lead", "interviewer"];

/** Opens the context for a process: `proc` names it in the logs and in ps (radar-conductor, radar-worker…), and
 *  `consoleLevel` is how much of its log also reaches the terminal. */
export function openCtx(proc: string, consoleLevel: Level | "off" = "warn"): Ctx {
  // What the process is called in Activity Monitor, ps and top: radar-conductor, radar-worker, radar-node…, not node.
  process.title = proc === "cli" ? "radar" : `radar-${proc}`;
  const home = ensureHome(defaultHome());
  const cfg = loadConfig(home);
  setTimeZone(cfg.timeZone); // every time Radar shows or reads is in your zone
  const db = openDb(home.db);
  const log = createLogger({ dir: home.logs, proc, console: consoleLevel });
  const actor = actorOf(process.env);
  return { home, cfg, db, log, actor };
}

export const poolCtx = (c: Ctx): PoolCtx => ({ db: c.db, home: c.home, log: c.log, actor: c.actor, budget: c.cfg.budget });
