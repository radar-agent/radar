// `radar pr shepherd on|off <o/r#n|url>... | --all [--repo R] [--on reviews,checks,conflicts,behind|default]`: spend workers
// on PRs' rounds, or only watch them; with --on, what starts a round on them.
import { parsePrRef, prKey } from "../../../forge/forge.ts";
import { prGaps, setShepherd, setShepherdOn } from "../../../prs/prs.ts";
import { bool, flag, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { PR_CONTEXT } from "./shared.ts";

const USAGE = "radar pr shepherd on|off <o/r#n>... | --all [--repo R] [--on reviews,checks,conflicts,behind|default]";

export default defineCommand({
  name: "pr shepherd",
  help: `${USAGE}   spend workers on a PR's rounds (on) or only watch it (off); --on: what starts a round on it (default: the prShepherdOn setting)`,
  context: PR_CONTEXT,
  run: (c, a) => {
    const [arg, ...more] = a.pos;
    if (arg !== "on" && arg !== "off") throw new UsageError(USAGE);
    const keys = more.map((m) => {
      const p = parsePrRef(m);
      if (!p) throw new UsageError(`${m}: a PR is owner/repo#n or its URL`);
      return prKey(p);
    });
    if (!keys.length && !bool(a, "all")) throw new UsageError("name the PRs, or --all");
    const which = bool(a, "all") ? { all: true, ...(flag(a, "repo") ? { repo: flag(a, "repo") as string } : {}) } : { keys };
    const triggers = flag(a, "on");
    if (triggers !== undefined && arg === "off") throw new UsageError("--on goes with on: what starts a round on a PR Radar shepherds");
    const t =
      triggers === undefined
        ? null
        : setShepherdOn(c.db, c.actor, triggers === "default" ? null : triggers.split(",").map((x) => x.trim()), which);
    const r = setShepherd(c.db, c.actor, arg === "on", which);
    c.log.info(
      "pr.shepherd",
      `${arg}: ${r.changed.join(", ") || "no change"}${t ? `; --on ${triggers}: ${t.changed.join(", ") || "no change"}` : ""}`,
    );
    const lines = [
      r.changed.length
        ? `Shepherding ${arg} for ${r.changed.length} PR(s)${r.changed.length <= 10 ? `: ${r.changed.join(", ")}` : ""}.${r.parked.length ? ` Back to the backlog or closed: ${r.parked.join(", ")}.` : ""}${arg === "on" ? " Their next read decides whether a round is needed." : ""}`
        : `Every PR named was already ${arg}.`,
      ...(t
        ? [
            t.changed.length
              ? `Rounds start on ${triggers === "default" ? "the prShepherdOn setting's kinds" : triggers} for ${t.changed.join(", ")}.`
              : `Rounds already started on ${triggers} for every PR named.`,
          ]
        : []),
      ...prGaps(c.db, r.changed),
    ];
    return out(lines.join("\n"));
  },
});
