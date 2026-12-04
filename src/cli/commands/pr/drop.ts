// `radar pr drop <url|o/r#n>`: stop following a PR.
import { parsePrRef, prKey } from "../../../github/github.ts";
import { dropPr, getPr, PrError } from "../../../github/prs.ts";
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
    dropPr(c.db, prKey(ref));
    return out(`Radar stopped following ${prKey(ref)}.`);
  },
});
