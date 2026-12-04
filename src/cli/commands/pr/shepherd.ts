// `radar pr shepherd on|off <o/r#n|url>... | --all [--repo R]`: spend workers on PRs' rounds, or only watch them.
import { parsePrRef, prKey } from "../../../github/github.ts";
import { setShepherd } from "../../../github/prs.ts";
import { bool, flag, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { PR_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "pr shepherd",
  help: "radar pr shepherd on|off <o/r#n>... | --all [--repo R]   spend workers on a PR's rounds (on) or only watch it (off)",
  context: PR_CONTEXT,
  run: (c, a) => {
    const [arg, ...more] = a.pos;
    if (arg !== "on" && arg !== "off") throw new UsageError("radar pr shepherd on|off <o/r#n>... | --all [--repo R]");
    const keys = more.map((m) => {
      const p = parsePrRef(m);
      if (!p) throw new UsageError(`${m}: a PR is owner/repo#n or its URL`);
      return prKey(p);
    });
    if (!keys.length && !bool(a, "all")) throw new UsageError("name the PRs, or --all");
    const r = setShepherd(
      c.db,
      c.actor,
      arg === "on",
      bool(a, "all") ? { all: true, ...(flag(a, "repo") ? { repo: flag(a, "repo") as string } : {}) } : { keys },
    );
    c.log.info("pr.shepherd", `${arg}: ${r.changed.join(", ") || "no change"}`);
    return out(
      r.changed.length
        ? `Shepherding ${arg} for ${r.changed.length} PR(s)${r.changed.length <= 10 ? `: ${r.changed.join(", ")}` : ""}.${r.parked.length ? ` Back to the backlog: ${r.parked.join(", ")}.` : ""}${arg === "on" ? " Their next read decides whether a round is needed." : ""}`
        : `Every PR named was already ${arg}.`,
    );
  },
});
