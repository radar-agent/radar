// What the `radar pr` verbs share. Each acting command resolves the PR from the worker's own ticket (or, for the person
// and the lead, from --pr) and checks the prPowers setting (src/prs/prs.ts).

import { dirname, resolve } from "node:path";
import type { Forge } from "../../../forge/forge.ts";
import { forgeFor } from "../../../forge/router.ts";
import { scopedPr } from "../../../prs/prs.ts";
import { type Args, flag } from "../../args.ts";
import type { Ctx } from "../../context.ts";

/** What the PR functions act with: the database, the config, the forge, and the home. */
export const prCtx = (c: Ctx, gh: Forge = forgeFor(c)) => ({ db: c.db, cfg: c.cfg, gh, home: c.home });

/** The PR a command acts on: its ticket's in a worker, else the one --pr names. */
export const scoped = (c: Ctx, a: Args) =>
  scopedPr(c.db, { ticket: process.env.RADAR_TICKET ?? null, pr: flag(a, "pr") ?? null, actor: c.actor });

/** Where a text's relative links to screenshots and recordings resolve: beside its --file, else the current folder. */
export const mediaBase = (a: Args) => {
  const f = flag(a, "file");
  return f ? dirname(resolve(f)) : process.cwd();
};

export const PR_CONTEXT = { proc: "pr", console: "off" } as const;
