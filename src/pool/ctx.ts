// What every pool and repo operation is given, and the error it throws for a request the pool refuses (src/pool/pool.ts,
// src/pool/repos.ts).
import type { Actor, Db } from "../data/db.ts";
import type { Home } from "../lib/home.ts";
import type { Budget } from "../lib/hygiene.ts";
import type { Logger } from "../lib/log.ts";

export class PoolError extends Error {
  override name = "PoolError";
}

export type PoolCtx = { db: Db; home: Home; log: Logger; actor: Actor; budget?: Budget };
