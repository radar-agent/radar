// `radar models enable|disable|reset <target> [--effort e]`: switch a harness, connection, model or one effort level of
// a model on or off, or back to its default.
import type { EffortLevel } from "../../../harness/routes.ts";
import { type Args, flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import type { Ctx } from "../../context.ts";
import { change, MODELS_CONTEXT } from "./shared.ts";

/** `on`: true to switch on, false off, null back to the default. */
export function switchTarget(c: Ctx, a: Args, on: boolean | null): number {
  const target = need(a.pos[0], "a harness (pi), connection (pi/openrouter) or model (claude/subscription/opus)");
  const effort = flag(a, "effort") as EffortLevel | undefined;
  return change(
    c,
    [{ op: "switch", target, on, ...(effort ? { effort } : {}) }],
    `${target}${effort ? ` @${effort}` : ""}: ${on === null ? "back to its default" : on ? "on" : "off"}.`,
  );
}

export default defineCommand({
  name: "models enable",
  help: `radar models enable|disable <target> [--effort max]   switch a harness (pi), connection (pi/openrouter), model
                                 (claude/subscription/opus) or one effort level of a model on or off`,
  context: MODELS_CONTEXT,
  run: (c, a) => switchTarget(c, a, true),
});
