// `radar models test <configuration>`: one small task that needs a tool call: time and cost.
import { testRoute } from "../../../harness/models-view.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { MODELS_CONTEXT, money } from "./shared.ts";

export default defineCommand({
  name: "models test",
  help: "radar models test <configuration>  one small task that needs a tool call: time and cost",
  context: MODELS_CONTEXT,
  run: (c, a) => {
    const route = need(a.pos[0], "configuration, e.g. pi/openrouter/z-ai/glm-5.3-flash");
    process.stderr.write(`Testing ${route}: one small task that needs a tool call…\n`);
    const r = testRoute(c, route);
    if (r.ok)
      return out(
        `✓ ${route} works: it read the file with a tool and answered correctly in ${(r.ms / 1000).toFixed(1)}s, for ${money(r.usd)}.`,
      );
    out(`✗ ${route}: ${r.error}`);
    return 1;
  },
});
