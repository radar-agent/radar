// `radar trunk status <trunk> [--repo R]`: where a trunk stands against the remote and the base, and what's on it.
import { local } from "../../../lib/time.ts";
import { trunkStatus } from "../../../pool/trunk.ts";
import { flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "trunk status",
  help: `radar trunk status <trunk> [--repo R]                     ahead/behind (here, the remote's trunk, the base),
                                                          what landed, what's finished and not landed, what runs`,
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const s = trunkStatus(c, need(a.pos[0], "the trunk"), flag(a, "repo"));
    const vs = (n: { ahead: number; behind: number }) => `${n.ahead} ahead, ${n.behind} behind`;
    return out(
      [
        `${s.repo}/${s.name} at ${s.local.slice(0, 9)} · trunk_push ${s.trunkPush}${s.pr ? ` · PR ${s.pr}` : ""}`,
        `  against the remote's ${s.name}: ${s.vsRemote ? vs(s.vsRemote) : "not on the remote yet"}`,
        `  against the remote's base: ${vs(s.vsBase)}`,
        s.landed.length
          ? `  landed (${s.landed.length}): ${s.landed.map((l) => `${l.ticket} ${l.title.slice(0, 50)} (${l.commits}, ${local(l.at, "date")})`).join("; ")}`
          : "  nothing landed yet",
        ...(s.waiting.length
          ? [`  finished, not landed: ${s.waiting.map((w) => `${w.ticket} ${w.title.slice(0, 50)} (${w.status})`).join("; ")}`]
          : []),
        ...(s.running.length ? [`  running on it: ${s.running.join(", ")}`] : []),
      ].join("\n"),
    );
  },
});
