// `radar models privacy [on|off]`: whether each connection may train on your code; on: never use one that may.
import { modelsView } from "../../../harness/models-view.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { change, MODELS_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "models privacy",
  help: "radar models privacy [on|off]    whether each connection may train on your code; on: never use one that may",
  context: MODELS_CONTEXT,
  run: (c, a) => {
    const arg = a.pos[0];
    const v = modelsView(c);
    if (arg !== "on" && arg !== "off") {
      const rows = v.tree.flatMap((h) =>
        h.connections
          .filter((cn) => cn.ready || cn.custom)
          .map(
            (cn) =>
              `  ${cn.key.padEnd(24)} ${cn.checked ? "checked by you" : cn.data.trains.padEnd(8)}  ${cn.data.why}${cn.data.check ? ` (${cn.data.check})` : ""}`,
          ),
      );
      return out(
        [
          `Never use models that may train on your code: ${v.privacy.noTraining ? "ON" : "off"} (radar models privacy on|off)`,
          `pi asks OpenRouter for providers that don't train: ${v.privacy.openRouterRouting ? "yes" : "no"}`,
          "",
          ...rows,
          "",
          "Checked your account's setting? radar models checked <connection>",
        ].join("\n"),
      );
    }
    return change(
      c,
      [{ op: "privacy", noTraining: arg === "on" }],
      arg === "on"
        ? "Radar won't run a model that may train on what it's sent: only your servers, API terms that don't train, connections you've checked, and OpenRouter providers that don't train (pi asks OpenRouter for those on every request). radar models privacy lists where each stands."
        : "Off: any model you've switched on may run. The flags stay on the Models page.",
    );
  },
});
