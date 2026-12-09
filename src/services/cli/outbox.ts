// `radar outbox`: what Radar would send that waits for the person's OK, and what came of the latest
// (src/services/outbox.ts). The person approves, edits, sends back or drops each in the inbox.

import { defineCommand } from "../../cli/command.ts";
import { out } from "../../cli/output.ts";
import { local } from "../../lib/time.ts";
import { recentOutbox } from "../outbox.ts";

export default defineCommand({
  name: "outbox",
  help: "radar outbox                     messages waiting for your OK (they're in the inbox), and what came of the latest",
  context: { proc: "cli", console: "off" },
  run: (c) => {
    const rows = recentOutbox(c.db, 30);
    if (!rows.length) return out("Nothing has waited for your OK yet.");
    return out(
      rows
        .map(
          (r) =>
            `${r.id}  ${r.status.padEnd(8)} ${local(r.created_at).slice(0, 16)}  ${r.service} ${r.action}: ${r.target}${r.status === "sent" || r.status === "failed" ? `\n${" ".repeat(r.id.length + 2)}${r.result ?? ""}` : r.status === "returned" ? `\n${" ".repeat(r.id.length + 2)}your note: ${r.note ?? ""}` : ""}`,
        )
        .join("\n"),
    );
  },
});
