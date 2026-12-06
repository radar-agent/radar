// `radar pr list [--off] [--all] [--stage S] [--review]`: every PR Radar follows, where it stands, whether it's
// shepherded, and what each waits on, by stage (no GitHub call).
import { heldWaiting, prHold } from "../../../prs/hold.ts";
import { listPrs, PR_STAGES, type PrStage, prStage, prStatus, STAGE_WORDS } from "../../../prs/prs.ts";
import { bool, flag, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { PR_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "pr list",
  help: `radar pr list [--off] [--all] [--stage S] [--review]    every open PR Radar follows (--all: closed ones too), by where it stands: its stage, whether it's shepherded, and what it waits on. --stage: ${PR_STAGES.join(", ")}; --review: only PRs asking for your review now`,
  context: PR_CONTEXT,
  run: (c, a) => {
    const stage = flag(a, "stage");
    if (stage && !PR_STAGES.includes(stage as PrStage))
      throw new UsageError(`--stage is one of: ${PR_STAGES.map((s) => `${s} (${STAGE_WORDS[s]})`).join(", ")}`);
    const all = listPrs(c.db, { open: !bool(a, "all") }).map((r) => {
      const s = prStatus(r);
      return { r, s, stage: s ? prStage(s.snap) : ("other" as PrStage) };
    });
    const rows = all
      .filter((x) => (!bool(a, "off") || !x.r.shepherd) && (!stage || x.stage === stage) && (!bool(a, "review") || x.s?.asked))
      .sort((x, y) => PR_STAGES.indexOf(x.stage) - PR_STAGES.indexOf(y.stage));
    if (!all.length)
      return out(
        "Radar isn't following any open PRs. It picks up PRs from its own branches in your repos, and ones you hand it with `radar pr adopt`.",
      );
    if (!rows.length) return out(`None of the ${all.length} PRs Radar follows match.`);
    return out(
      rows
        .map(
          ({ r, s, stage: st }) =>
            `${r.key.padEnd(28)} ${st.padEnd(16)} ${r.shepherd ? "on " : "off"} ${r.kind === "review" ? "review " : "ours   "} ${s?.asked ? "your-review " : "            "}${(r.ticket ?? "").padEnd(10)} ${heldWaiting(prHold(c.db, c.cfg, r), s ? s.waiting : "not read yet")}  ${r.title.slice(0, 60)}`,
        )
        .join("\n"),
    );
  },
});
