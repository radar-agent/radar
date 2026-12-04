// `radar models list [search] [--connection c] [--max N] [--all]`: models on offer (--all: switched off too).
import { modelsView } from "../../../harness/models-view.ts";
import { bool, flag } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { k, MODELS_CONTEXT, money } from "./shared.ts";

export default defineCommand({
  name: "models list",
  help: "radar models list [search] [--connection pi/openrouter] [--max N] [--all]   models on offer (--all: switched off too)",
  context: MODELS_CONTEXT,
  run: (c, a) => {
    const v = modelsView(c, { refresh: bool(a, "refresh") });
    const q = (a.pos[0] ?? "").toLowerCase();
    const max = flag(a, "max") ? Number(flag(a, "max")) : null;
    const rows = v.tree
      .flatMap((h) => h.connections.flatMap((cn) => cn.models.map((m) => ({ cn, m }))))
      .filter(
        ({ cn, m }) =>
          (bool(a, "all") || m.enabled) &&
          (!q || m.route.toLowerCase().includes(q)) &&
          (!flag(a, "connection") || cn.key === flag(a, "connection")) &&
          (max === null || (m.cost?.output ?? 0) <= max),
      );
    if (!rows.length)
      return out(
        bool(a, "all")
          ? "No models match."
          : "No models switched on match. --all shows the ones that are off; radar models enable <model> switches one on.",
      );
    return out(
      [
        `${"configuration".padEnd(58)} ${"ctx".padStart(5)} ${"in".padStart(7)} ${"out".padStart(7)}  ${"trains".padEnd(8)} effort`,
        ...rows.map(
          ({ m }) =>
            `${(m.enabled ? "" : "(off) ") + m.route}`.padEnd(58) +
            ` ${k(m.context).padStart(5)} ${(m.cost ? money(m.cost.input) : "plan").padStart(7)} ${(m.cost ? money(m.cost.output) : "plan").padStart(7)}  ${m.data.trains.padEnd(8)} ${
              m.efforts
                .filter((e) => e.enabled)
                .map((e) => e.level)
                .join("/") || "-"
            }`,
        ),
        "",
        'Prices are USD per million tokens; "plan" runs on a subscription.',
        "trains: no = not trained on; setting = your account's setting decides; may = may train; unknown = Radar doesn't know (radar models privacy).",
      ].join("\n"),
    );
  },
});
