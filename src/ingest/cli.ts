// The ingest module's command and its section of `radar help`.
import type { Command } from "../cli/command.ts";
import type { Section } from "../cli/help.ts";
import ingest from "./cli/ingest.ts";

export const COMMANDS: Command[] = [ingest];

export const HELP: Section = {
  id: "meetings",
  after: "voices",
  title: "meetings (notes and transcripts become commitments, decisions and what was learned, each citing its line)",
  entries: ["ingest", "ingest#2", "ingest#3", "ingest#4"],
};
