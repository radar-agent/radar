// `radar models checked|unchecked <connection>`: you've turned training off in that account (or read its terms).
import { type Args, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import type { Ctx } from "../../context.ts";
import { change, MODELS_CONTEXT } from "./shared.ts";

export function markChecked(c: Ctx, a: Args, on: boolean): number {
  const conn = need(a.pos[0], "connection, e.g. claude/subscription");
  return change(
    c,
    [{ op: "checked", connection: conn, on }],
    on
      ? `${conn}: marked checked: you've turned training off (or read its terms), so it counts as not trained on.`
      : `${conn}: no longer marked checked.`,
  );
}

export default defineCommand({
  name: "models checked",
  help: "radar models checked|unchecked <connection>   you've turned training off in that account (or read its terms)",
  context: MODELS_CONTEXT,
  run: (c, a) => markChecked(c, a, true),
});
