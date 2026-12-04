// `radar pr list [--off] [--all]`: every PR Radar follows, whether it's shepherded, and what each waits on.
import { listPrs, prStatus } from "../../../github/prs.ts";
import { bool } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { PR_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "pr list",
  help: "radar pr list [--off] [--all]    every open PR Radar follows (--all: closed ones too), whether it's shepherded, and what each is waiting on",
  context: PR_CONTEXT,
  run: (c, a) => {
    const rows = listPrs(c.db, { open: !bool(a, "all") }).filter((r) => !bool(a, "off") || !r.shepherd);
    if (!rows.length)
      return out(
        "Radar isn't following any open PRs. It picks up PRs from its own branches in your repos, and ones you hand it with `radar pr adopt`.",
      );
    return out(
      rows
        .map((r) => {
          const s = prStatus(r);
          return `${r.key.padEnd(28)} ${r.shepherd ? "on " : "off"} ${r.kind === "review" ? "review " : "ours   "} ${(r.ticket ?? "").padEnd(10)} ${s ? s.waiting : "not read yet"}  ${r.title.slice(0, 60)}`;
        })
        .join("\n"),
    );
  },
});
