// `radar forge test <host> [--user U]`: can Radar reach it with that token, and as whom.
import { normalForgeHost } from "../../../forge/hosts.ts";
import { testForge } from "../../../forge/router.ts";
import { flag, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { FORGE_CONTEXT, forgeErrors, hostArg } from "./shared.ts";

export default defineCommand({
  name: "forge test",
  help: "radar forge test <host>              can Radar reach it with that token, and as whom",
  context: FORGE_CONTEXT,
  run: (c, a) =>
    forgeErrors(() => {
      const host = hostArg(a.pos[0]);
      const entry =
        c.cfg.forges.find((f) => normalForgeHost(f.host) === host && (!flag(a, "user") || f.user === flag(a, "user"))) ??
        (host === "github.com" ? { host, kind: "github" as const } : null);
      if (!entry) throw new UsageError(`${host} isn't connected (radar forge list)`);
      const t = testForge(c, entry);
      if (t.ok) return out(`${host}: connected as ${t.who}`);
      process.stderr.write(`${host}: ${t.why}\n`);
      return 1;
    }),
});
