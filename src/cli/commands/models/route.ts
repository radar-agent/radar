// `radar models route <role|*> <configuration>... | --clear`: a role's configurations, best first.
import { setRoleRoutes } from "../../../harness/models-view.ts";
import { bool, need, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { MODELS_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "models route",
  help: [
    "radar models route <role|*> <configuration>...   a role's configurations, best first (* is every role not named)",
    "radar models route <role|*> --clear",
  ],
  context: MODELS_CONTEXT,
  run: (c, a) => {
    const [arg, ...more] = a.pos;
    const role = need(arg, "role (or *)");
    const clear = bool(a, "clear");
    if (!clear && !more.length) throw new UsageError("radar models route <role|*> <configuration>... (best first), or --clear");
    const cur = setRoleRoutes(c, role, clear ? null : more);
    return out(clear ? `${role} uses ${cur["*"] ? "the default" : "harness + models"} again.` : `${role}: ${cur[role]?.join(" → ")}`);
  },
});
