// `radar trunk rebase-onto-base <trunk> [--ask <id>]`: rebase onto the remote's base (rewrites), queued tickets too.
import { rebaseOntoBase } from "../../../pool/trunk.ts";
import { flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "trunk rebase-onto-base",
  help: "radar trunk rebase-onto-base <trunk> [--ask <id>]         rebase onto the remote's base (rewrites), queued tickets too",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const arg = a.pos[0];
    const repo = flag(a, "repo");
    const r = rebaseOntoBase(c, need(arg, "the trunk"), {
      ...(repo ? { repo } : {}),
      ...(flag(a, "ask") ? { ask: flag(a, "ask") as string } : {}),
    });
    const moved = r.tickets.filter((t) => t.ok).map((t) => t.ticket);
    const stuck = r.tickets.filter((t) => !t.ok);
    return out(
      [
        `${arg} rebased: ${r.from.slice(0, 9)} → ${r.to.slice(0, 9)}. Not pushed.`,
        ...(moved.length ? [`Queued tickets moved with it: ${moved.join(", ")}.`] : []),
        ...stuck.map((t) => `${t.ticket} left as it was: ${t.why}`),
      ].join("\n"),
    );
  },
});
