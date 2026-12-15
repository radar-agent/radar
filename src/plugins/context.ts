// What a plugin check knows of where it runs, read from Radar's records: the harnesses installed here (or the one
// asked about), the services the person connected (the services table, whoever keeps it), the plugin's settings.
import type { Db } from "../data/db.ts";
import * as services from "../data/tables/services.ts";
import type { Ability } from "../harness/harness.ts";
import { adapter, harnessNames, hasAbility, installed } from "../harness/registry.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { settingIsSet } from "./config.ts";
import { listPlugins } from "./plugins.ts";
import type { CheckCtx } from "./requirements.ts";
import { unapproved } from "./scopes.ts";

export type Where = {
  /** Check against this harness only (`--harness`); otherwise every installed one. */
  harness?: string | null;
  /** The run is the harness's own terminal UI (the lead's tab, workerMode interactive). */
  interactive?: boolean;
  env?: NodeJS.ProcessEnv;
};

/** A service's row as the person left it: connected, and the access agents have (its `access` option, when it has one). */
function serviceAccess(db: Db, id: string): { access: "read" | "write" } | null {
  const row = services.get(db, id);
  if (row?.status !== "connected") return null;
  let access: string | undefined;
  try {
    access = (JSON.parse(row.settings || "{}") as { options?: Record<string, string> }).options?.access;
  } catch {}
  return { access: access === "read" ? "read" : "write" };
}

export function checkCtx(c: { db: Db; home: Home; cfg: Config }, w: Where = {}): CheckCtx {
  const interactive = w.interactive ?? c.cfg.workerMode === "interactive";
  const names = w.harness ? [adapter(w.harness).name] : harnessNames().filter((h) => installed(h));
  return {
    home: c.home,
    env: w.env ?? process.env,
    platform: process.platform,
    harnesses: names.map((name) => ({
      name,
      label: adapter(name).label,
      has: (a: Ability) => hasAbility(name, a, { interactive }),
    })),
    service: (id) => serviceAccess(c.db, id),
    setting: (plugin, key) => settingIsSet(c, plugin, key),
    installed: (name) => listPlugins(c.home).some((p) => p.name === name),
    unapproved: (p) => unapproved(c.db, p),
  };
}
