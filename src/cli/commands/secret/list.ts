// `radar secret list` (or ls): names, where each lives, the last four characters, when last used.
import { local } from "../../../lib/time.ts";
import { backend, listSecrets, vaultFile } from "../../../secrets/vault.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { SECRET_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "secret list",
  aliases: ["secret ls"],
  help: "radar secret list (or ls)        names, where each lives, the last four characters, when last used",
  context: SECRET_CONTEXT,
  run: (c) => {
    const rows = listSecrets(c.db);
    if (!rows.length)
      return out(
        `No secrets yet. radar secret set NAME stores one (in your ${backend() === "keychain" ? "Radar's keychain" : `vault file, ${vaultFile(c.home)}`}).`,
      );
    return out(
      rows
        .map((s) => {
          const where = s.source === "op" ? `1Password ${s.ref}` : s.source === "cmd" ? `\`${s.ref}\`` : s.source;
          return `${s.name.padEnd(24)} ${where.padEnd(14)} ${s.tail ? `…${s.tail}` : "    "}  set ${local(s.set_at, "date")}  ${s.last_used_at ? `used ${local(s.last_used_at)}` : "not used yet"}`;
        })
        .join("\n"),
    );
  },
});
