// A plugin's settings (its manifest's `userConfig`): a plain one in the module's table, a `sensitive` one in Radar's
// vault under PLUGIN_<PLUGIN>_<KEY>. Setting one is the person's: a sensitive value is a credential, and a plain one
// can point the plugin's scripts at a folder or an account. Values reach the plugin only in the process Radar starts
// for it (`radar plugin run`, its MCP servers), never an agent's environment.
import { type Actor, type Db, event } from "../data/db.ts";
import { isPerson } from "../lib/actor.ts";
import type { Home } from "../lib/home.ts";
import { nowMs } from "../lib/time.ts";
import { deleteSecret, getMeta, NAME_RE, readSecret, setSecret } from "../secrets/vault.ts";
import * as settings from "./data/plugin-settings.ts";
import type { UserConfigEntry } from "./manifest.ts";
import { findPlugin } from "./plugins.ts";

export class ConfigError extends Error {
  override name = "ConfigError";
}

/** The vault's name for a plugin's sensitive setting. */
export const secretName = (plugin: string, key: string) => `PLUGIN_${plugin}_${key}`.toUpperCase().replace(/[^A-Z0-9]+/g, "_");

const entryOf = (home: Home, plugin: string, key: string): UserConfigEntry | undefined =>
  findPlugin(home, plugin)?.manifest.json.userConfig?.[key];

/** Whether a setting has a value (or a default). */
export function settingIsSet(c: { db: Db; home: Home }, plugin: string, key: string): boolean {
  const e = entryOf(c.home, plugin, key);
  if (e?.default !== undefined) return true;
  return e?.sensitive ? Boolean(getMeta(c.db, secretName(plugin, key))) : Boolean(settings.get(c.db, plugin, key));
}

/** Every setting's value, its default when unset; a sensitive one read from the vault. For the process Radar starts for
 *  the plugin only. */
export function settingValues(c: { db: Db; home: Home }, plugin: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, e] of Object.entries(findPlugin(c.home, plugin)?.manifest.json.userConfig ?? {})) {
    const v = e.sensitive ? readSecret(c, secretName(plugin, k), { touch: true }).value : (settings.get(c.db, plugin, k)?.value ?? null);
    if (v !== null) out[k] = v;
    else if (e.default !== undefined) out[k] = String(e.default);
  }
  return out;
}

/** What each setting is, and whether it's set (never a sensitive value). */
export function describeSettings(c: { db: Db; home: Home }, plugin: string) {
  return Object.entries(findPlugin(c.home, plugin)?.manifest.json.userConfig ?? {}).map(([key, e]) => ({
    key,
    title: e.title ?? key,
    description: e.description ?? "",
    type: e.type,
    required: Boolean(e.required),
    sensitive: Boolean(e.sensitive),
    set: settingIsSet(c, plugin, key),
    value: e.sensitive ? null : (settings.get(c.db, plugin, key)?.value ?? (e.default !== undefined ? String(e.default) : null)),
  }));
}

/** Checks a value against its setting's type. */
function checkValue(key: string, e: UserConfigEntry, v: string): void {
  if (e.type === "number") {
    const n = Number(v);
    if (!Number.isFinite(n)) throw new ConfigError(`${key} is a number`);
    if (e.min !== undefined && n < e.min) throw new ConfigError(`${key} is at least ${e.min}`);
    if (e.max !== undefined && n > e.max) throw new ConfigError(`${key} is at most ${e.max}`);
  }
  if (e.type === "boolean" && v !== "true" && v !== "false") throw new ConfigError(`${key} is true or false`);
}

/** Sets (or, with null, clears) one setting. The person's only: `isPerson` refuses any agent in code, as the policy
 *  refuses the command. */
export function setSetting(c: { db: Db; home: Home }, actor: Actor, plugin: string, key: string, value: string | null): void {
  if (!isPerson(String(actor))) throw new ConfigError("a plugin's settings are the person's: tell them what to set and why");
  const p = findPlugin(c.home, plugin);
  if (!p) throw new ConfigError(`no plugin ${plugin} (radar plugin list)`);
  const e = p.manifest.json.userConfig?.[key];
  if (!e)
    throw new ConfigError(
      `${plugin} has no setting ${key}${Object.keys(p.manifest.json.userConfig ?? {}).length ? ` (it has: ${Object.keys(p.manifest.json.userConfig ?? {}).join(", ")})` : ""}`,
    );
  if (e.sensitive) {
    const name = secretName(plugin, key);
    if (!NAME_RE.test(name)) throw new ConfigError(`${plugin}'s ${key} makes a vault name too long (${name})`);
    if (value === null) deleteSecret(c, String(actor), name);
    else setSecret(c, String(actor), name, value);
  } else if (value === null) settings.remove(c.db, plugin, key);
  else {
    checkValue(key, e, value);
    settings.upsert(c.db, { plugin, key, value, set_by: String(actor), set_at: nowMs() });
  }
  event(c.db, actor, "plugin_setting", null, { plugin, key, sensitive: Boolean(e.sensitive), cleared: value === null });
}
