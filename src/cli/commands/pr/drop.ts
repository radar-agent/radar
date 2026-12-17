// `radar pr drop <url|o/r#n>`: stop following a PR.
import { parsePrRef, prKey } from "../../../forge/forge.ts";
import { dropPr, getPr, PrError, type PrRow, prStatus } from "../../../prs/prs.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { PR_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "pr drop",
  context: PR_CONTEXT,
  run: (c, a) => {
    const ref = parsePrRef(need(a.pos[0], "the PR's URL or owner/repo#n"));
    if (!ref || !getPr(c.db, prKey(ref))) throw new PrError("Radar doesn't follow that PR");
    const asked = prStatus(getPr(c.db, prKey(ref)) as PrRow)?.asked;
    dropPr(c.db, c.cfg, c.actor, prKey(ref));
    const still = asked ? " It asks for your review, so the next read follows it again, as a PR to review." : "";
    return out(`Radar stopped following ${prKey(ref)}.${still}`);
  },
});
