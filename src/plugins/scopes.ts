// What a plugin may use of the person's connected services: its scopes. A plugin asks for them in its manifest
// (`metadata.radar.services`, the plugin's and its skills'), the person approves them, and its commands then use them
// whichever role runs them (src/services/script-use.ts reads RADAR_PLUGIN_SERVICES, which run.ts sets from here). A
// plugin that asks for more than was approved gets nothing until the person approves again; asking for less needs no
// approval.
import { type Actor, type Db, event } from "../data/db.ts";
import { isPerson } from "../lib/actor.ts";
import { nowMs } from "../lib/time.ts";
import * as grants from "./data/plugin-grants.ts";
import type { Plugin } from "./plugins.ts";

export type Access = "read" | "write";
export type Scopes = Record<string, Access>;

export class ScopeError extends Error {}

/** Every service the plugin or one of its skills asks for, at the most access any asks. */
export function requestedScopes(p: Plugin): Scopes {
  const r = p.manifest.radar;
  const out: Scopes = {};
  for (const n of [r, ...Object.values(r.skills ?? {})])
    for (const [id, access] of Object.entries(n.services ?? {})) if (out[id] !== "write") out[id] = access;
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/** What the person approved for the plugin, and when, or null when they never have. */
export function approval(db: Db, name: string): { scopes: Scopes; by: string; at: number } | null {
  const row = grants.get(db, name);
  if (!row) return null;
  let scopes: Scopes = {};
  try {
    scopes = JSON.parse(row.scopes) as Scopes;
  } catch {}
  return { scopes, by: row.granted_by, at: row.granted_at };
}

const covers = (had: Access | undefined, want: Access) => had === "write" || had === want;

/** The scopes the plugin asks for that the person hasn't approved: new services, or write where read was approved. */
export function unapproved(db: Db, p: Plugin): Scopes {
  const had = approval(db, p.name)?.scopes ?? {};
  return Object.fromEntries(Object.entries(requestedScopes(p)).filter(([id, a]) => !covers(had[id], a)));
}

/** What the plugin's commands may use now: all it asks for once that's approved, else nothing. */
export function grantedScopes(db: Db, p: Plugin): Scopes {
  return Object.keys(unapproved(db, p)).length ? {} : requestedScopes(p);
}

/** Scopes as RADAR_PLUGIN_SERVICES carries them: `linear:read,slack:write`. */
export const scopesVar = (s: Scopes): string =>
  Object.entries(s)
    .map(([id, a]) => `${id}:${a}`)
    .join(",");

/** One scope in words: "read Linear", "read and change Slack". */
export const scopeWords = (id: string, a: Access): string => {
  const name = id.charAt(0).toUpperCase() + id.slice(1);
  return a === "write" ? `read and change ${name}` : `read ${name}`;
};

/** Records the person's approval of everything the plugin asks for now. Only the person approves: an agent, or the
 *  lead relaying them, can't (`human:<you> via <role>` isn't the person here). */
export function approveScopes(c: { db: Db }, actor: Actor, p: Plugin): Scopes {
  if (!isPerson(String(actor)))
    throw new ScopeError(`approving what the ${p.name} plugin may use is the person's: tell them radar plugin approve ${p.name}`);
  const scopes = requestedScopes(p);
  grants.upsert(c.db, { plugin: p.name, scopes: JSON.stringify(scopes), granted_by: String(actor), granted_at: nowMs() });
  event(c.db, actor, "plugin_scopes_approved", null, { plugin: p.name, scopes });
  return scopes;
}

/** Takes back what the person approved; the plugin asks again before its commands use any service. Narrowing only, so
 *  the person or the lead may. */
export function revokeScopes(c: { db: Db }, actor: Actor, name: string): boolean {
  const a = String(actor);
  if (!(isPerson(a) || a === "agent:lead" || a.endsWith(" via lead")))
    throw new ScopeError(`taking back a plugin's access is your lead's (today, Radar) or the person's: say why in your handoff`);
  if (!grants.get(c.db, name)) return false;
  grants.remove(c.db, name);
  event(c.db, actor, "plugin_scopes_revoked", null, { plugin: name });
  return true;
}

/** Forgets a removed plugin's approval, so the same name added again asks again. */
export const forgetScopes = (db: Db, name: string) => grants.remove(db, name);
