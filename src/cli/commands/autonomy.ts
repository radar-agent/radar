// `radar autonomy`: what Radar may do on its own, each with where it stands and what would turn it on
// (src/context/capabilities.ts).
import { capabilityReport } from "../../context/capabilities.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "autonomy",
  aliases: ["capabilities"],
  help: "radar autonomy                 what Radar may do on its own now, what decides each, and what would turn on the rest",
  context: { proc: "cli", console: "warn" },
  run: (c) => out(capabilityReport(c)),
});
