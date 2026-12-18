// `radar role set <name> --<field> <value>…`: change a role (what widens it, asked by an agent, waits for the person).
import { setRole } from "../../../roles/edit.ts";
import { need, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { afterChange, patchOf, ROLE_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "role set",
  text: { flags: ["prompt"] },
  help: `radar role set <name> [--description|--prompt|--script|--exits|--tier|--skills|--domains|--budget|--kind worker|system …]
                               [--models "<configuration> …"] [--tools read,write,… --read-only true|false
                               --commits true|false --mcp a,b --services a,b --plugins a,b --why "…"]   change one (what widens it,
                               asked by an agent, waits for the person's yes in their inbox; narrowing applies at once)`,
  context: ROLE_CONTEXT,
  run: (c, a) => {
    const p = patchOf(a);
    if (!Object.keys(p).length && !a.flags.has("models"))
      throw new UsageError(
        "radar role set <name> --description|--prompt|--script|--tier|--skills|--domains|--budget|--kind|--models|--tools|--read-only|--commits|--mcp|--services|--plugins …",
      );
    const r = setRole(c.db, c.home, c.actor, need(a.pos[0], "a role"), p);
    const done = Object.keys(p).filter((k) => !(r.pending && k in r.pending));
    return out(
      [
        ...(done.length
          ? [`${r.name} changed (${done.join(", ")}). Undo: radar role history ${r.name}, then radar role restore <change>.`]
          : []),
        ...afterChange(c, a, r),
      ].join("\n"),
    );
  },
});
