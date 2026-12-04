// `radar identity history`: every change to the identity files, newest first.
import { identityHistory } from "../../../identity/identity.ts";
import { local } from "../../../lib/time.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "identity history",
  context: { proc: "cli", console: "info" },
  run: (c) =>
    out(
      identityHistory(c.db)
        .map((h) => `#${h.seq}  ${local(h.at)}  ${h.file}  ${h.actor}`)
        .join("\n") || "(no changes yet)",
    ),
});
