// `radar models route [<role|*> [<configuration>... | --clear]]`: a role's configurations, best first; with none given,
// what each role (or one) runs on and starts on now.
import { modelsView, roleRouteLine, setRoleRoutes } from "../../../harness/models-view.ts";
import { bool, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { MODELS_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "models route",
  help: [
    "radar models route [<role>]        what each role (or that one) runs on, best first, and what it starts on now",
    "radar models route <role|*> <configuration>...   set a role's configurations, best first (* is every role not named)",
    "radar models route <role|*> --clear",
  ],
  context: MODELS_CONTEXT,
  run: (c, a) => {
    const [role, ...more] = a.pos;
    const clear = bool(a, "clear");
    if (!clear && !more.length) {
      const roles = modelsView(c)
        .groups.flatMap((g) => g.roles)
        .filter((r) => role === undefined || role === "*" || r.name === role);
      if (!roles.length) throw new UsageError(`no role ${role} (radar role list)`);
      return out(roles.map(roleRouteLine).join("\n"));
    }
    if (role === undefined) throw new UsageError("radar models route <role|*> <configuration>... (best first), or --clear");
    const cur = setRoleRoutes(c, role, clear ? null : more);
    return out(clear ? `${role} uses ${cur["*"] ? "the default" : "harness + models"} again.` : `${role}: ${cur[role]?.join(" → ")}`);
  },
});
