// `radar models`: the four layers (harness, connection, model, effort), which may be used, what each costs and how it
// has done here, and which configuration each role runs on. On its own it's `radar models status`; its verbs are in
// models/. The Models page does the same through the same modules (src/harness/catalog.ts, models-view.ts, offers.ts).
import { UsageError } from "../args.ts";
import { defineCommand, runIn } from "../command.ts";
import { MODELS_CONTEXT } from "./models/shared.ts";
import status from "./models/status.ts";

export default defineCommand({
  name: "models",
  aliases: ["model"],
  context: MODELS_CONTEXT,
  run: (c, a) => {
    if (!a.pos[0]) return runIn(status, c, a);
    throw new UsageError("radar models [brief|list|enable|disable|reset|pick|add|budget|note|route|test|key|server]");
  },
});
