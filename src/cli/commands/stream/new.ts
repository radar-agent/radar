// `radar stream new <name> …`: a workstream (the stream resource's create).
import { perform, type Record_ } from "../../../resources/registry.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { said, streamInput } from "./shared.ts";

export default defineCommand({
  name: "stream new",
  text: { flags: ["goal", "milestone", "done-when", "title-match"] },
  aliases: ["stream create"],
  help: `radar stream new <name> [--title "…"] [--base <trunk>] [--epic <id>] [--repo R] [--title-match "regex"]
          [--reserve N] [--checkouts repo=N,…] [--cap N] [--lend] [--priority N] [--land local|pr]
          [--land-by lead|person] [--default-base <trunk>] [--on-demand]
                              --base/--epic/--repo/--title-match say which tickets are in it (any of them; a
                              stream:<name> label always is); --reserve: workers only it may use; --checkouts: checkouts
                              in a repo only it may lease; --lend: others may use them while it has nothing ready
                              --land-by: who takes its local work once review passes (lead: Radar lands it; person: your inbox)
                              --default-base: the branch a ticket filed into it without --base starts from
                              --on-demand: it runs work as it arrives (review requests) and is never asked to be planned`,
  context: { proc: "cli", console: "info" },
  run: (c, a) =>
    said(c, perform(c, "stream", "create", { input: { name: need(a.pos[0], "stream name"), ...streamInput(a, null) } }) as Record_),
});
