// `radar pr diff [--pr o/r#n] [--files]`: a PR's change from its base, read from git in the repo's clone.
import { parsePrRef, prKey } from "../../../forge/forge.ts";
import { findRepo } from "../../../pool/repos.ts";
import { prDiff } from "../../../prs/diff.ts";
import { getPr, PrError } from "../../../prs/prs.ts";
import { bool, flag, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { PR_CONTEXT, scoped } from "./shared.ts";

export default defineCommand({
  name: "pr diff",
  help: "radar pr diff [--pr o/r#n] [--files]   a PR's change from its base (--files: the files, added/modified/deleted), from git",
  context: PR_CONTEXT,
  run: (c, a) => {
    const named = flag(a, "pr") ?? a.pos[0];
    const parsed = named ? parsePrRef(named) : null;
    if (named && !parsed) throw new UsageError("a PR: owner/repo#n or its URL");
    const row = parsed ? getPr(c.db, prKey(parsed)) : scoped(c, a);
    if (!row) throw new PrError("Radar doesn't follow that PR");
    const repo = row.repo ? findRepo(c.db, row.repo) : null;
    if (!repo) throw new PrError(`${row.key} isn't in one of Radar's repos, so there's no clone to read it from`);
    return out(prDiff(row, repo, { files: bool(a, "files") }).trimEnd() || "(no changes)");
  },
});
