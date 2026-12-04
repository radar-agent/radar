// The harness registry: every agent runtime Radar can drive, each described by one adapter (src/harness/harness.ts,
// HarnessAdapter). Everything that used to ask "is this Claude Code or pi?" asks the adapter instead: its label, its
// effort levels, how it logs in, how its hook talks, what it supports. Adding a harness is writing an adapter and
// listing it here; nothing else branches on a harness's name.
//
// Today: Claude Code (claude), pi, Codex (codex), Grok Build (grok), all native adapters with a hard veto on tool calls. Agents that only
// speak ACP (Goose, OpenCode, Gemini CLI…) are the next family (docs/plans/machines.md): one generic adapter, driven by
// data, whose veto is advisory; the Models page warns when one is chosen for a role that changes things.
import type { Config } from "../lib/config.ts";
import { nowMs } from "../lib/time.ts";
import { claudeAdapter } from "./claude.ts";
import { codexAdapter } from "./codex.ts";
import type { DataUse } from "./data-use.ts";
import { grokAdapter } from "./grok/index.ts";
import type { Harness, HarnessAdapter, ModelInfo } from "./harness.ts";
import { type Discovery, discoveryCache } from "./offers.ts";
import { piAdapter } from "./pi.ts";
import type { Route } from "./routes.ts";

export const ADAPTERS: HarnessAdapter[] = [claudeAdapter, piAdapter, codexAdapter, grokAdapter];

export class UnknownHarness extends Error {
  override name = "UnknownHarness";
}

/** The adapter for a harness, or undefined for a name Radar doesn't know. */
export const adapterOf = (name: string): HarnessAdapter | undefined => ADAPTERS.find((a) => a.name === name);
/** The adapter for a harness; throws for a name Radar doesn't know. */
export function adapter(name: string): HarnessAdapter {
  const a = adapterOf(name);
  if (!a) throw new UnknownHarness(`no harness ${name} (Radar knows ${ADAPTERS.map((x) => x.name).join(", ")})`);
  return a;
}
export const harnessNames = () => ADAPTERS.map((a) => a.name);
/** What people call a harness: Claude Code, pi, Codex (its name, for one Radar doesn't know). */
export const harnessLabel = (name: string) => adapterOf(name)?.label ?? name;
/** Whether a harness is known and installed. */
export const installed = (name: string) => adapterOf(name)?.available() ?? false;
export const makeHarness = (cfg: Config, name: string): Harness => adapter(name).create(cfg);

/** What `--model` gets for a configuration: Claude Code and Codex take the model, pi takes provider/model. */
export const harnessModel = (r: Route): string | null => (!r.model ? null : (adapterOf(r.harness)?.modelArg(r) ?? r.model));
/** What Radar knows about a configuration's model without running anything (cheap: files and caches only). */
export const modelInfo = (r: Route): ModelInfo =>
  adapterOf(r.harness)?.modelInfo(r) ?? { custom: false, efforts: null, cost: null, context: null };

/** Whether a configuration's provider may train on what it's sent (src/harness/data-use.ts). */
export const dataUse = (r: Route, custom = modelInfo(r).custom): DataUse =>
  adapterOf(r.harness)?.dataUse(r, { custom }) ?? { trains: "unknown", why: `Radar doesn't know ${r.harness}` };

/** A harness without a hard veto, chosen for a role that changes files or runs commands: why that's worth a second look
 *  (Radar can't stop its tool calls), or null. The choice stays the person's; this is the warning. */
export function vetoWarning(harness: string, writes: boolean): string | null {
  const a = adapterOf(harness);
  if (!a || a.supports.veto === "hard" || !writes) return null;
  return `${a.label} can't be stopped before a tool call runs (its veto is ${a.supports.veto}): Radar's guardrails only advise it. Fine for read-only roles; for one that changes code, only if you trust it with the checkout.`;
}

/** The caveats shown beside a harness's switch: its own, then what follows from what it doesn't support. */
export const harnessNotes = (a: HarnessAdapter): string[] => [
  ...a.notes,
  ...(a.supports.mcp ? [] : ["No MCP servers from Radar's services yet: a role that needs one runs elsewhere"]),
];

const TTL = 10 * 60_000;
/** What this machine offers, read from every harness (cached ten minutes; `refresh` reads again). `secrets`: names in
 *  Radar's vault (a connection on an API key is ready when its key is there). `extraModels`: model ids you added by
 *  hand to a connection (src/harness/catalog.ts), offered even when its listing doesn't show them. */
export function discover(o: { refresh?: boolean; secrets?: Iterable<string>; extraModels?: Record<string, string[]> } = {}): Discovery {
  const c = discoveryCache.value;
  if (c && !o.refresh && nowMs() - c.at < TTL) return c;
  const secrets = new Set(o.secrets ?? []);
  const harnesses: Discovery["harnesses"] = [];
  const offers: Discovery["offers"] = [];
  for (const a of ADAPTERS) {
    const d = a.discover({ secrets, extraModels: o.extraModels ?? {} });
    harnesses.push({ ...d.status, label: a.label, supports: a.supports, notes: harnessNotes(a) });
    offers.push(...d.offers);
  }
  discoveryCache.value = { at: nowMs(), harnesses, offers };
  return discoveryCache.value;
}
