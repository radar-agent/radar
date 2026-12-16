// `radar context <ticket> | --role <r> --task "…" [--show]`: the compiled starting context and its size
// (src/context/compile.ts).
import { compile } from "../../context/compile.ts";
import { chooseRole } from "../../tasks/stage-roles.ts";
import { getTicket } from "../../tasks/tickets.ts";
import { bool, flag, flags, UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";
import { out } from "../output.ts";

export default defineCommand({
  name: "context",
  text: { flags: ["task"] },
  help: 'radar context <ticket> | --role <r> --task "…" [--show]   the compiled starting context and its size',
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const id = a.pos[0];
    const ticket = id ? getTicket(c.db, id) : null;
    if (id && !ticket) throw new UsageError(`no ticket ${id}`);
    const role = flag(a, "role") ?? (ticket ? chooseRole(c, { ticket }).role : "lead");
    const cc = compile(c, { role, ticket, task: flag(a, "task"), scopes: flags(a, "scope"), dryRun: true });
    const lines = [
      `role ${cc.role.name} · ${cc.tokens} tokens of ${cc.role.budget} budget · ${cc.rules.length} rule(s)`,
      ...cc.sections
        .filter((s) => s.tokens)
        .map((s) => `  ${s.name.padEnd(8)} ${String(s.tokens).padStart(6)}${s.trimmed ? "  (trimmed)" : ""}`),
    ];
    if (bool(a, "show")) lines.push("", "===== system =====", cc.system, "", "===== first message =====", cc.prompt);
    return out(lines.join("\n"));
  },
});
