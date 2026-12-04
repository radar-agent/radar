// `radar identity gaps`: what Radar still doesn't know about you, and how it could learn it.
import { gaps } from "../../../identity/identity.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "identity gaps",
  context: { proc: "cli", console: "info" },
  run: (c) =>
    out(
      gaps(c.db, c.home)
        .map((g) => `- ${g.what}\n    ${g.how}`)
        .join("\n") || "Radar knows the basics.",
    ),
});
