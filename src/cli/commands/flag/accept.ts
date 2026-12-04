// `radar flag accept <n>`: take a flag from the digest (src/learn/sleep.ts).
import { resolveFlag } from "../../../learn/sleep.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "flag accept",
  help: "radar flag accept|reject <n>     resolve a flag from the digest",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const n = a.pos[0];
    resolveFlag(c.db, c.actor, Number(need(n, "flag number")), true);
    return out(`flag ${n} accepted`);
  },
});
