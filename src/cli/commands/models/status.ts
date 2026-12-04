// `radar models` (`radar models status`): what's switched on, who runs what, and what's held.
import { modelsView } from "../../../harness/models-view.ts";
import { local } from "../../../lib/time.ts";
import { bool } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { MODELS_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "models status",
  help: "radar models                     what's switched on, who runs what, and what's held",
  context: MODELS_CONTEXT,
  run: (c, a) => {
    const v = modelsView(c, { refresh: bool(a, "refresh") });
    const lines: string[] = [];
    for (const h of v.tree) {
      lines.push(
        `${h.label}${h.version ? ` ${h.version}` : ""}: ${!h.installed ? "not installed" : !h.enabled ? "SWITCHED OFF" : h.detail}`,
      );
      if (h.installed && h.warning) lines.push(`  ! ${h.warning}`);
      for (const cn of h.connections.filter((x) => x.ready || x.custom || !x.enabled)) {
        const on = cn.models.filter((m) => m.enabled).length;
        const caps = cn.budgets
          .map((b) => `$${b.spent.toFixed(2)}/$${b.usd} this ${b.window}${b.over ? (b.action === "hold" ? " OVER, held" : " OVER") : ""}`)
          .join(", ");
        lines.push(
          `  ${cn.key.padEnd(24)} ${!cn.enabled ? "off" : `${on} of ${cn.listed} model(s) on${cn.mode === "pick" ? " (picked)" : ""}`}${caps ? `; ${caps}` : ""}${cn.held ? `; HELD until ${local(cn.held.until)} (${cn.held.kind})` : ""}`,
        );
      }
    }
    if (v.legacy.active)
      lines.push(
        "",
        `No configurations chosen: every role runs on harness ${v.legacy.harness} (${v.legacy.frontier}). radar models route * <configuration>… sets the default.`,
      );
    for (const g of v.groups) {
      lines.push("", g.name);
      for (const r of g.roles)
        lines.push(
          `  ${r.name.padEnd(14)} ${r.routes.map((x, i) => `${i + 1}. ${x.route}${x.state === "ok" ? "" : ` [${x.state}: ${x.why}]`}`).join("   ")}${r.own ? "" : `  (${r.from})`}`,
        );
    }
    return out(lines.join("\n"));
  },
});
