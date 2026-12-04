// `radar models pick <connection> all|pick`: use every model it offers, or only the ones you switch on.
import { need, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { change, MODELS_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "models pick",
  help: "radar models pick <connection> all|pick    use every model it offers, or only the ones you switch on",
  context: MODELS_CONTEXT,
  run: (c, a) => {
    const conn = need(a.pos[0], "connection, e.g. pi/openrouter");
    const mode = need(a.pos[1], "all or pick");
    if (mode !== "all" && mode !== "pick") throw new UsageError("radar models pick <connection> all|pick");
    return change(
      c,
      [{ op: "mode", connection: conn, mode }],
      mode === "pick"
        ? `${conn} uses only the models you switch on (radar models enable ${conn}/<model>).`
        : `${conn} uses every model it offers, except ones you switch off.`,
    );
  },
});
