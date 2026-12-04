// `radar pr round <o/r#n> --brief "…"|--file f`: queue a round on the PR's own branch with your brief.
import { readFileSync } from "node:fs";
import { parsePrRef, prKey } from "../../../github/github.ts";
import { getPr, PrError, queueRound } from "../../../github/prs.ts";
import { flag, need, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { PR_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "pr round",
  help: 'radar pr round <o/r#n> --brief "…"|--file f   queue a round on the PR\'s own branch with your brief (files its ticket if it has none)',
  context: PR_CONTEXT,
  run: (c, a) => {
    const ref = parsePrRef(need(a.pos[0], "the PR: owner/repo#n or its URL"));
    const row = ref ? getPr(c.db, prKey(ref)) : null;
    if (!row) throw new PrError("Radar doesn't follow that PR (radar pr adopt it first)");
    const f = flag(a, "file");
    const brief = f ? readFileSync(f, "utf8") : (flag(a, "brief") ?? "");
    if (!brief.trim()) throw new UsageError('the round\'s brief: --brief "…" or --file f');
    const t = queueRound(c.db, c.actor, row, brief);
    return out(
      `Queued a round on ${row.key} as ${t.id}, on its branch ${t.branch}, with your brief. Radar's later reads are appended to it for reference; they don't replace it.`,
    );
  },
});
