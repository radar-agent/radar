// `radar forge hook <host>`: set up a webhook from that host, so Radar reads its PRs at once.
import { hookForge } from "../../../forge/manage.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { FORGE_CONTEXT, forgeErrors, hostArg } from "./shared.ts";

export default defineCommand({
  name: "forge hook",
  help: `radar forge hook <host>              set up a webhook from that host, so Radar reads its PRs at once: prints the
                                     address and secret to paste into the repo's (or organisation's) webhook settings`,
  context: FORGE_CONTEXT,
  run: (c, a) =>
    forgeErrors(() => {
      const host = hostArg(a.pos[0]);
      const h = hookForge(c, host);
      return out(
        [
          `In ${host}, add a webhook to each repo (or its organisation), with:`,
          `  Target URL:   ${h.urls[0]}${h.urls.length > 1 ? `   (or ${h.urls.slice(1).join(", ")}: whichever ${host} can reach)` : ""}`,
          "  Content type: application/json",
          `  Secret:       ${h.secret}`,
          `  Events:       ${h.events}`,
          "",
          `The secret is shown once (it's in Radar's vault as ${h.vaultName}); running this again makes a new one. The conductor listens on port ${h.port} from its next start (radar stop, then radar). Polling carries on regardless: a webhook only makes Radar read sooner.`,
        ].join("\n"),
      );
    }),
});
