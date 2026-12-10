// `radar help [<command>]`: every command, or the entries for one (`radar help pr`, `radar help rule depart`), each
// from its own help (src/cli/help.ts). Made with the list it shows, which lists it (commands/index.ts), so neither
// imports the other.
import { type Command, defineCommand } from "../command.ts";
import { helpFor } from "../help.ts";
import { out } from "../output.ts";

export const helpCommand = (all: () => readonly Command[]) =>
  defineCommand({ name: "help", aliases: ["--help"], hidden: true, context: null, run: (a) => out(helpFor(all(), a.pos.join(" "))) });
