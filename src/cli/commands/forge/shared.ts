// What the `radar forge` verbs share: the host they name, and a setup error shown as a usage error (src/forge/manage.ts).
import { normalForgeHost } from "../../../forge/hosts.ts";
import { ForgeSetupError } from "../../../forge/manage.ts";
import { need, UsageError } from "../../args.ts";

export const FORGE_CONTEXT = { proc: "cli", console: "off" } as const;

export const hostArg = (raw: string | undefined) => normalForgeHost(need(raw, "the host, e.g. git.home.lan or git.home.lan:3000"));

/** Runs `f`, a forge's setup error becoming what the person typed wrong. */
export function forgeErrors<T>(f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof ForgeSetupError) throw new UsageError(e.message);
    throw e;
  }
}
