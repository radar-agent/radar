// `radar stream [ls]`: each stream, what it holds, uses and matches; then General.
import { defineCommand } from "../../command.ts";
import { printStreams } from "./shared.ts";

export default defineCommand({
  name: "stream list",
  aliases: ["stream ls"],
  help: "radar stream                  each stream: what it holds, uses and matches; then General",
  context: { proc: "cli", console: "info" },
  run: (c) => printStreams(c),
});
