// `radar secret rm NAME`: take a secret out of the vault.
import { deleteSecret } from "../../../secrets/vault.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { SECRET_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "secret rm",
  aliases: ["secret remove", "secret delete"],
  help: "radar secret rm NAME             radar secret import <.env file> [--only A,B]   (moves a .env's keys in; names only)",
  context: SECRET_CONTEXT,
  run: (c, a) => {
    const n = need(a.pos[0], "the secret's name");
    return out(deleteSecret({ home: c.home, db: c.db }, c.actor, n) ? `${n} is gone from the vault.` : `There's no ${n} in the vault.`);
  },
});
