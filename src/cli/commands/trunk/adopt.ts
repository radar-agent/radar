// `radar trunk adopt <trunk> --from <branch> [--ask <id>]`: the trunk becomes a branch rebased elsewhere.
import { adoptTrunk } from "../../../pool/trunk.ts";
import { flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "trunk adopt",
  help: `radar trunk adopt <trunk> --from <branch> [--ask <id>]   the trunk becomes a branch rebased elsewhere (a worker's,
                                                          conflicts resolved): force-push with a lease (rewrites),
                                                          local trunk and queued tickets follow`,
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const arg = a.pos[0];
    const repo = flag(a, "repo");
    const r = adoptTrunk(c, need(arg, "the trunk"), need(flag(a, "from"), "--from <branch or commit>"), {
      ...(repo ? { repo } : {}),
      ...(flag(a, "ask") ? { ask: flag(a, "ask") as string } : {}),
    });
    const moved = r.tickets.filter((t) => t.ok).map((t) => t.ticket);
    return out(
      [
        `${arg} is now ${flag(a, "from")} (${r.to.slice(0, 9)}): pushed with a lease (was ${r.from?.slice(0, 9) ?? "not on the remote"}); the local trunk matches.`,
        ...(moved.length ? [`Queued tickets moved with it: ${moved.join(", ")}.`] : []),
        ...r.tickets.filter((t) => !t.ok).map((t) => `${t.ticket} left as it was: ${t.why}`),
      ].join("\n"),
    );
  },
});
