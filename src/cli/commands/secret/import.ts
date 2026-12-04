// `radar secret import <.env file> [--only A,B]`: move a .env's keys into the vault.
import { existsSync } from "node:fs";
import { importDotenv } from "../../../secrets/vault.ts";
import { flags, need, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { SECRET_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "secret import",
  context: SECRET_CONTEXT,
  run: (c, a) => {
    const path = need(a.pos[0], "the .env file to import");
    if (!existsSync(path)) throw new UsageError(`no file ${path}`);
    const only = flags(a, "only");
    const r = importDotenv({ home: c.home, db: c.db }, c.actor, path, only.length ? only : undefined);
    const lines = [
      r.imported.length ? `Moved into the vault: ${r.imported.join(", ")}.` : "Nothing to import.",
      ...r.skipped.map((s) => `  skipped ${s.name}: ${s.why}`),
      ...(r.imported.length
        ? [`The file still holds them. Once Radar works without it, delete it (or move it out of any repo) so there's one copy.`]
        : []),
    ];
    return out(lines.join("\n"));
  },
});
