// `radar help`: every command, each from its own help (src/cli/help.ts). Made with the list it shows, which lists it
// (commands/index.ts), so neither imports the other.
import { type Command, defineCommand } from "../command.ts";
import { helpText } from "../help.ts";
import { out } from "../output.ts";

export const helpCommand = (all: () => readonly Command[]) =>
  defineCommand({ name: "help", aliases: ["--help"], hidden: true, context: null, run: () => out(helpText(all())) });
