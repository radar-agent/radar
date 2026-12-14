// `radar secret set NAME [--ref op://… | --cmd "…"]`: store a value (typed at a hidden prompt, or piped in), or point at
// it. Never an argument: those land in shell history.
import { setSecret, vaultFile } from "../../../secrets/vault.ts";
import { flag, need, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { readValue } from "../../prompt.ts";
import { SECRET_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "secret set",
  help: [
    "radar secret set NAME            store a value: typed at a hidden prompt, or piped in (… | radar secret set NAME)",
    'radar secret set NAME --ref op://vault/item/field | --cmd "<command that prints it>"   point at it instead',
  ],
  context: SECRET_CONTEXT,
  run: (c, a) => {
    const n = need(a.pos[0], "the secret's name, e.g. SLACK_BOT_TOKEN");
    const ref = flag(a, "ref");
    const cmd = flag(a, "cmd");
    if (a.pos.length > 1)
      throw new UsageError("don't put the value on the command line (it lands in your shell history): radar secret set NAME, then type it");
    const value = ref ? ref : cmd ? `cmd:${cmd}` : readValue(n);
    if (ref && !ref.startsWith("op://")) throw new UsageError("--ref takes a 1Password reference, op://vault/item/field");
    const m = setSecret({ home: c.home, db: c.db }, c.actor, n, value);
    const where =
      m.source === "op"
        ? `a reference to ${m.ref}`
        : m.source === "cmd"
          ? `\`${m.ref}\`, run each time it's needed`
          : m.source === "keychain"
            ? "Radar's keychain"
            : vaultFile(c.home);
    return out(`${n} is in ${where}${m.tail ? ` (…${m.tail})` : ""}. Radar reads it when it acts; agents never see it.`);
  },
});
