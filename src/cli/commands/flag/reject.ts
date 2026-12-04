// `radar flag reject <n>`: turn down a flag from the digest (src/learn/sleep.ts).
import { resolveFlag } from "../../../learn/sleep.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "flag reject",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const n = a.pos[0];
    resolveFlag(c.db, c.actor, Number(need(n, "flag number")), false);
    return out(`flag ${n} rejected`);
  },
});
