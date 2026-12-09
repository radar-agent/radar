// `radar services`: on its own, what Radar is connected to (as `radar connect`); its verbs (set, read) are in services/.
import { UsageError } from "../../cli/args.ts";
import { defineCommand } from "../../cli/command.ts";
import { printServices } from "./connect.ts";
import { serviceArg } from "./services/shared.ts";

export default defineCommand({
  name: "services",
  aliases: ["service"],
  context: { proc: "services", console: "off" },
  run: async (c, a) => {
    const [verb, id] = a.pos;
    if (!verb) return await printServices(c);
    serviceArg(c.cfg, verb, id);
    throw new UsageError("", "services");
  },
});
