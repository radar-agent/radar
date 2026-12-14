// `radar secret move`: moves the secrets set before Radar had its own keychain out of the login keychain, once.
import { moveFromLogin } from "../../../secrets/vault.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { SECRET_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "secret move",
  help: "radar secret move                moves secrets from your login keychain into Radar's own (macOS asks for your password once)",
  context: SECRET_CONTEXT,
  run: (c) => {
    const r = moveFromLogin({ home: c.home, db: c.db });
    const lines = [
      r.moved.length
        ? `Moved into Radar's keychain: ${r.moved.join(", ")}.`
        : "Nothing to move: Radar's keychain holds every keychain secret.",
      ...r.failed.map((f) => `${f.name}: ${f.why}`),
      ...(r.moved.length ? ["The old copies are still in your login keychain (service radar:…); Keychain Access can delete them."] : []),
    ];
    return out(lines.join("\n"));
  },
});
