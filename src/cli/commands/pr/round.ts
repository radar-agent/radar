// `radar pr round <o/r#n> --brief "…"|--file f`: queue a round on the PR's own branch with your brief, kept as the PR's
// round guidance until a model's round uses it (src/prs/guidance.ts).
import { readFileSync } from "node:fs";
import { parsePrRef, prKey } from "../../../forge/forge.ts";
import { getPr, PrError, queueRound } from "../../../prs/prs.ts";
import { flag, need, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { fresh, PR_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "pr round",
  help: 'radar pr round <o/r#n> --brief "…"|--file f   queue a round on the PR\'s own branch with your brief (files its ticket if it has none); the brief goes to the next round a model runs',
  context: PR_CONTEXT,
  run: (c, a) => {
    const ref = parsePrRef(need(a.pos[0], "the PR: owner/repo#n or its URL"));
    const row = ref ? getPr(c.db, prKey(ref)) : null;
    if (!row) throw new PrError("Radar doesn't follow that PR (radar pr adopt it first)");
    const f = flag(a, "file");
    const brief = f ? readFileSync(f, "utf8") : (flag(a, "brief") ?? "");
    if (!brief.trim()) throw new UsageError('the round\'s brief: --brief "…" or --file f');
    const t = queueRound(c.db, c.actor, fresh(c, row), brief);
    return out(
      `Queued a round on ${row.key} as ${t.id}, on its branch ${t.branch}, with your brief. It's kept apart from Radar's reads, which never replace it, and goes to the next round a model runs (a script role's round leaves it waiting); once a model's round has had it, it's done.`,
    );
  },
});
