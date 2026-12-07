// `radar stream hold <name> --why "…" [--until <date>] [--all]`: start no new work in it until it's resumed; with
// --all, nothing at all (rounds, reviews and step-backs on its open PRs included).
import { parseWhen } from "../../../lib/time.ts";
import { holdStream } from "../../../tasks/autonomy.ts";
import { bool, flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { printStreams } from "./shared.ts";

export default defineCommand({
  name: "stream hold",
  help: 'radar stream hold <name|general> --why "…" [--until <date>] [--all]   start no new work in it until it\'s resumed; rounds on its open PRs still run unless --all',
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const id = need(a.pos[0], "stream name");
    const until = flag(a, "until");
    holdStream(c, c.actor, id, {
      why: need(flag(a, "why"), "--why (it's shown wherever the hold is)"),
      until: until === undefined ? null : parseWhen(until, "--until"),
      all: bool(a, "all"),
    });
    return printStreams(c, [id]);
  },
});
