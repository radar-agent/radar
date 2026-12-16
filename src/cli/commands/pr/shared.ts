// What the `radar pr` verbs share. Each acting command resolves the PR from the worker's own ticket (or, for the person
// and the lead, from --pr), reads its state from the git host first (`acting`), and checks the prPowers setting
// (src/prs/prs.ts).

import { dirname, resolve } from "node:path";
import type { Forge } from "../../../forge/forge.ts";
import { forgeFor } from "../../../forge/router.ts";
import { freshPr, type PrRow, scopedPr } from "../../../prs/prs.ts";
import { type Args, flag } from "../../args.ts";
import type { Ctx } from "../../context.ts";

/** What the PR functions act with: the database, the config, the forge, and the home. */
export const prCtx = (c: Ctx, gh: Forge = forgeFor(c)) => ({ db: c.db, cfg: c.cfg, gh, home: c.home });

/** The PR a command acts on: its ticket's in a worker, else the one --pr names. */
export const scoped = (c: Ctx, a: Args) =>
  scopedPr(c.db, { ticket: process.env.RADAR_TICKET ?? null, pr: flag(a, "pr") ?? null, actor: c.actor });

/** The PR a command acts on (`scoped`), its state read from the git host now (one light request): one that merged or
 *  closed since Radar's last read is refused, never acted on. */
export const acting = (c: Ctx, a: Args, gh: Forge = forgeFor(c)): PrRow => fresh(c, scoped(c, a), gh);

/** `row` as the git host has it now, before a command acts on it (freshPr). */
export const fresh = (c: Ctx, row: PrRow, gh: Forge = forgeFor(c)): PrRow => freshPr({ db: c.db, gh, log: c.log }, c.actor, row);

/** Where a text's relative links to screenshots and recordings resolve: beside its --file, else the current folder. */
export const mediaBase = (a: Args) => {
  const f = flag(a, "file");
  return f ? dirname(resolve(f)) : process.cwd();
};

export const PR_CONTEXT = { proc: "pr", console: "off" } as const;
