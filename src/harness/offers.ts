// What models this machine can run, and how to set more up: the shared discovery types, and pi's side. pi offers
// every model `pi --list-models` shows: hosted providers that have a key, and OpenAI-compatible servers declared in
// pi's models.json. Prices come from pi's catalog (models-store.json) or the server's entry in models.json.
// Radar never reads or prints a key. It writes one only when given one (setProviderKey), into pi's own file, and
// checks it with `pi auth check`, which reports ready or not without the credential.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { EFFORT_LEVELS, type EffortLevel } from "../lib/effort.ts";
import { run } from "../lib/run.ts";
import { nowMs } from "../lib/time.ts";
import type { ModelInfo, Supports } from "./harness.ts";

export type Offer = {
  /** The configuration that runs it, without effort: `claude/subscription/opus`, `pi/openrouter/deepseek/…`. */
  route: string;
  harness: string;
  /** The connection's key (`claude/subscription`, `pi/openrouter`) and its id within the harness. */
  connectionKey: string;
  connection: string;
  /** The pi provider, or null for Claude Code. */
  provider: string | null;
  model: string;
  /** Context window and output limit, in tokens, when known. */
  context: number | null;
  maxOut: number | null;
  thinking: boolean | null;
  images: boolean | null;
  /** The effort levels this model has (empty: none to choose). */
  efforts: EffortLevel[];
  /** USD per million tokens; null when unknown or covered by a subscription; 0 for a server you run. */
  cost: { input: number; output: number } | null;
  /** Runs on a server you declared (local or on your network), not a hosted provider. */
  custom: boolean;
};

/** How a connection authenticates. */
export type AuthKind = "subscription" | "api-key" | "oauth" | "server" | "default";
export type ConnectionStatus = {
  key: string;
  harness: string;
  id: string;
  name: string;
  auth: AuthKind;
  ready: boolean;
  why: string | null;
  custom: boolean;
  baseUrl?: string;
  env?: string;
  models: number;
};
/** A pi connection, in the provider-keyed shape. */
export type ProviderStatus = {
  id: string;
  name: string;
  ready: boolean;
  why: string | null;
  custom: boolean;
  baseUrl?: string;
  models: number;
  env?: string;
};
/** `label`, `supports`, `notes` and `enabled` are filled in from the adapter by the registry. */
export type HarnessStatus = {
  name: string;
  label?: string;
  supports?: Supports;
  notes?: string[];
  installed: boolean;
  ready: boolean;
  detail: string;
  version?: string;
  providers?: ProviderStatus[];
  connections: ConnectionStatus[];
};
export type Discovery = { at: number; harnesses: HarnessStatus[]; offers: Offer[] };

/** pi's built-in hosted providers Radar offers to set up with a key (the id pi uses, a name, its env variable). */
export const PI_PROVIDERS: { id: string; name: string; env: string }[] = [
  { id: "openrouter", name: "OpenRouter", env: "OPENROUTER_API_KEY" },
  { id: "anthropic", name: "Anthropic", env: "ANTHROPIC_API_KEY" },
  { id: "openai", name: "OpenAI", env: "OPENAI_API_KEY" },
  { id: "google", name: "Google Gemini", env: "GEMINI_API_KEY" },
  { id: "deepseek", name: "DeepSeek", env: "DEEPSEEK_API_KEY" },
  { id: "mistral", name: "Mistral", env: "MISTRAL_API_KEY" },
  { id: "groq", name: "Groq", env: "GROQ_API_KEY" },
  { id: "cerebras", name: "Cerebras", env: "CEREBRAS_API_KEY" },
  { id: "xai", name: "xAI", env: "XAI_API_KEY" },
  { id: "fireworks", name: "Fireworks", env: "FIREWORKS_API_KEY" },
  { id: "together", name: "Together AI", env: "TOGETHER_API_KEY" },
  { id: "moonshotai", name: "Moonshot AI", env: "MOONSHOT_API_KEY" },
  { id: "zai", name: "Z.ai", env: "ZAI_API_KEY" },
  { id: "huggingface", name: "Hugging Face", env: "HF_TOKEN" },
  { id: "vercel-ai-gateway", name: "Vercel AI Gateway", env: "AI_GATEWAY_API_KEY" },
];

/** Servers people run, as presets for adding one: the OpenAI-compatible URL each serves by default. */
export const SERVER_PRESETS: { id: string; name: string; baseUrl: string; note: string }[] = [
  {
    id: "ollama",
    name: "Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    note: "ollama serve; pull a model with tool calling (qwen3-coder, gpt-oss) and raise its context (OLLAMA_CONTEXT_LENGTH=32768)",
  },
  {
    id: "lmstudio",
    name: "LM Studio",
    baseUrl: "http://127.0.0.1:1234/v1",
    note: "start the server in LM Studio's Developer tab, with a model loaded",
  },
  {
    id: "llamacpp",
    name: "llama.cpp",
    baseUrl: "http://127.0.0.1:9931/v1",
    note: "llama serve -ngl all -c 32768 (router mode; models load on demand)",
  },
  {
    id: "vllm",
    name: "vLLM",
    baseUrl: "http://127.0.0.1:8000/v1",
    note: "vllm serve <model> --enable-auto-tool-choice --tool-call-parser <parser>",
  },
];

export const piDir = (env: NodeJS.ProcessEnv = process.env) => env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
const readJson = (file: string): Record<string, unknown> => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
};
/** Writes a JSON file the owner alone can read, atomically. */
function writePrivate(file: string, data: unknown): void {
  mkdirSync(join(file, ".."), { recursive: true });
  const tmp = `${file}.radar-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  chmodSync(file, 0o600);
}

/** "1M", "131.1K", "128000" → tokens. */
export function tokens(s: string | undefined): number | null {
  const m = /^([\d.]+)\s*([KM]?)$/i.exec((s ?? "").trim());
  if (!m) return null;
  return Math.round(Number(m[1]) * (m[2]?.toUpperCase() === "M" ? 1_000_000 : m[2]?.toUpperCase() === "K" ? 1_000 : 1));
}

/** Parses `pi --list-models`: a header line, then provider, model, context, max-out, thinking, images. */
export function parsePiModels(
  text: string,
): { provider: string; model: string; context: number | null; maxOut: number | null; thinking: boolean | null; images: boolean | null }[] {
  const lines = text.split("\n").filter((l) => l.trim());
  const head = lines.findIndex((l) => /^provider\s+model\s+context/i.test(l.trim()));
  if (head < 0) return [];
  return lines
    .slice(head + 1)
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p.length >= 2)
    .map((p) => ({
      provider: p[0] as string,
      model: p[1] as string,
      context: tokens(p[2]),
      maxOut: tokens(p[3]),
      thinking: p[4] === "yes" ? true : p[4] === "no" ? false : null,
      images: p[5] === "yes" ? true : p[5] === "no" ? false : null,
    }));
}

type ModelsJson = {
  providers?: Record<
    string,
    {
      name?: string;
      baseUrl?: string;
      api?: string;
      apiKey?: string;
      models?: { id: string; name?: string; contextWindow?: number; maxTokens?: number; cost?: { input: number; output: number } }[];
    }
  >;
};
export const readModelsJson = (dir = piDir()): ModelsJson => readJson(join(dir, "models.json")) as ModelsJson;

function piCost(
  provider: string,
  model: string,
  custom: ModelsJson,
  store: Record<string, { models?: StoreModel[] }>,
): { input: number; output: number } | null {
  const c = custom.providers?.[provider]?.models?.find((m) => m.id === model)?.cost;
  if (c) return { input: c.input, output: c.output };
  const s = store[provider]?.models?.find((m) => m.id === model)?.cost;
  return s ? { input: s.input, output: s.output } : null;
}

type PiCheck = { ready: boolean; why: string | null; authType: string | null };
type PiCheckJson = { provider?: string; status?: string; reason?: string; authType?: string };
const checkOf = (j: PiCheckJson): PiCheck => ({
  ready: j.status === "ready",
  why: j.status === "ready" ? null : (j.reason ?? j.status ?? "unknown").replace(/_/g, " "),
  authType: j.authType ?? null,
});

function piCheck(provider: string): PiCheck {
  const r = run("pi", ["auth", "check", "--provider", provider, "--json"], { timeoutMs: 20_000, input: "" });
  try {
    return checkOf(JSON.parse(r.stdout.trim().split("\n").at(-1) ?? "{}") as PiCheckJson);
  } catch {
    return { ready: false, why: (r.stderr || r.stdout).trim().slice(0, 200) || "pi auth check failed", authType: null };
  }
}

/** `pi auth check` for each provider. pi checks one provider per call, about a second each, so the calls run side by
 *  side in one shell (the providers are its arguments, never part of the script) and each JSON reply names its
 *  provider. One missing from the replies is checked on its own, for pi's own words on why. */
export function piChecks(providers: string[]): Map<string, PiCheck> {
  const out = new Map<string, PiCheck>();
  if (!providers.length) return out;
  const script = 'for p in "$@"; do pi auth check --provider "$p" --json </dev/null 2>/dev/null & done; wait';
  const r = run("sh", ["-c", script, "sh", ...providers], { timeoutMs: 30_000, input: "" });
  for (const line of r.stdout.split("\n")) {
    try {
      const j = JSON.parse(line) as PiCheckJson;
      if (typeof j.provider === "string" && providers.includes(j.provider)) out.set(j.provider, checkOf(j));
    } catch {}
  }
  for (const p of providers) if (!out.has(p)) out.set(p, piCheck(p));
  return out;
}

type StoreModel = {
  id: string;
  reasoning?: boolean;
  thinkingLevelMap?: Record<string, string | null>;
  cost?: { input: number; output: number };
  contextWindow?: number;
};
/** The effort levels a pi model has: those its catalog maps; a reasoning model without a map gets off…high (pi's own
 *  default; xhigh and max are opt-in); a model that doesn't reason, none. */
export function piEfforts(m: { reasoning?: boolean; thinkingLevelMap?: Record<string, string | null> } | undefined): EffortLevel[] {
  if (!m) return [];
  const map = m.thinkingLevelMap ?? {};
  const mapped = EFFORT_LEVELS.filter((e) => typeof map[e] === "string");
  if (mapped.length) return mapped;
  return m.reasoning ? ["off", "low", "medium", "high"] : [];
}

let files: { at: number; store: Record<string, { models?: StoreModel[] }>; custom: ModelsJson } | null = null;
/** What Radar knows about a configuration's model without running anything (pi's files, read at most once a minute,
 *  so cheap enough for every conductor tick): whether it's on a server you run, its effort levels, price and context. */
export function piModelInfo(connection: string | null, model: string | null): ModelInfo {
  if (!connection || !model) return { custom: false, efforts: null, cost: null, context: null };
  if (!files || nowMs() - files.at > 60_000) {
    const dir = piDir();
    files = {
      at: nowMs(),
      store: readJson(join(dir, "models-store.json")) as Record<string, { models?: StoreModel[] }>,
      custom: readModelsJson(dir),
    };
  }
  const own = files.custom.providers?.[connection];
  const custom = Boolean(own?.baseUrl) && !PI_PROVIDERS.some((p) => p.id === connection);
  const m =
    (own?.models as StoreModel[] | undefined)?.find((x) => x.id === model) ?? files.store[connection]?.models?.find((x) => x.id === model);
  return {
    custom,
    efforts: m ? piEfforts(m) : custom ? [] : null,
    cost: m?.cost ? { input: m.cost.input, output: m.cost.output } : custom ? { input: 0, output: 0 } : null,
    context: m?.contextWindow ?? null,
  };
}

/** The last discovery, shared with src/harness/registry.ts (which runs it): changing a key or a server forgets it. */
export const discoveryCache: { value: Discovery | null } = { value: null };

/** pi's connections and models, for its adapter: every hosted provider with a key or a login, and every server in its
 *  models.json. Assumes pi is installed. */
export function discoverPi(o: { extraModels: Record<string, string[]> }): { status: HarnessStatus; offers: Offer[] } {
  const offers: Offer[] = [];
  const add = (x: Omit<Offer, "route" | "provider" | "connectionKey">) =>
    offers.push({
      ...x,
      connectionKey: `${x.harness}/${x.connection}`,
      route: `${x.harness}/${x.connection}/${x.model}`,
      provider: x.connection,
    });
  const dir = piDir();
  const custom = readModelsJson(dir);
  const store = readJson(join(dir, "models-store.json")) as Record<string, { models?: StoreModel[] }>;
  const listed = parsePiModels(run("pi", ["--list-models"], { timeoutMs: 60_000, input: "" }).stdout);
  const v = run("pi", ["--version"], { timeoutMs: 10_000, input: "" }).stdout.trim();
  const byProvider = new Map<string, number>();
  const isCustom = (p: string) => Boolean(custom.providers?.[p]?.baseUrl) && !PI_PROVIDERS.some((x) => x.id === p);
  const seen = new Set<string>();
  for (const m of listed) {
    byProvider.set(m.provider, (byProvider.get(m.provider) ?? 0) + 1);
    seen.add(`${m.provider}/${m.model}`);
    const own = (custom.providers?.[m.provider]?.models as StoreModel[] | undefined)?.find((x) => x.id === m.model);
    const sm = own ?? store[m.provider]?.models?.find((x) => x.id === m.model);
    add({
      harness: "pi",
      connection: m.provider,
      model: m.model,
      context: m.context,
      maxOut: m.maxOut,
      thinking: m.thinking,
      images: m.images,
      efforts: piEfforts(sm ?? { reasoning: m.thinking ?? false }),
      cost: isCustom(m.provider)
        ? (piCost(m.provider, m.model, custom, store) ?? { input: 0, output: 0 })
        : piCost(m.provider, m.model, custom, store),
      custom: isCustom(m.provider),
    });
  }
  for (const [key, ids] of Object.entries(o.extraModels)) {
    const [h, conn] = key.split("/");
    if (h !== "pi" || !conn) continue;
    for (const id of ids)
      if (!seen.has(`${conn}/${id}`))
        add({
          harness: "pi",
          connection: conn,
          model: id,
          context: null,
          maxOut: null,
          thinking: null,
          images: null,
          efforts: [...EFFORT_LEVELS],
          cost: null,
          custom: isCustom(conn),
        });
  }
  const connections: ConnectionStatus[] = [];
  const ids = new Set([...PI_PROVIDERS.map((p) => p.id), ...byProvider.keys(), ...Object.keys(custom.providers ?? {})]);
  const checks = piChecks([...ids].filter((id) => !isCustom(id)));
  for (const id of ids) {
    const known = PI_PROVIDERS.find((p) => p.id === id);
    const n = byProvider.get(id) ?? 0;
    if (isCustom(id)) {
      const p = custom.providers?.[id];
      connections.push({
        key: `pi/${id}`,
        harness: "pi",
        id,
        name: p?.name ?? id,
        auth: "server",
        ready: n > 0,
        why: n ? null : "no models listed",
        custom: true,
        baseUrl: p?.baseUrl,
        models: n,
      });
      continue;
    }
    const c = checks.get(id) as PiCheck;
    connections.push({
      key: `pi/${id}`,
      harness: "pi",
      id,
      name: known?.name ?? id,
      auth: c.authType === "oauth" ? "oauth" : "api-key",
      ready: n > 0 || c.ready,
      why: n > 0 || c.ready ? null : c.why,
      custom: false,
      env: known?.env,
      models: n,
    });
  }
  connections.sort((a, b) => Number(b.ready) - Number(a.ready) || Number(b.custom) - Number(a.custom) || a.name.localeCompare(b.name));
  const ready = connections.filter((p) => p.ready);
  return {
    offers,
    status: {
      name: "pi",
      installed: true,
      ready: ready.length > 0,
      version: v,
      connections,
      providers: connections.map((x) => ({
        id: x.id,
        name: x.name,
        ready: x.ready,
        why: x.why,
        custom: x.custom,
        baseUrl: x.baseUrl,
        models: x.models,
        env: x.env,
      })),
      detail: ready.length
        ? `${ready.length} connection(s) ready: ${ready.map((p) => p.name).join(", ")}`
        : "installed, but no provider has a key or server yet",
    },
  };
}

export class OfferError extends Error {
  override name = "OfferError";
}

/** Saves an API key for one of pi's hosted providers, in pi's own credential file (owner-only), then checks pi accepts
 *  it. Undone if pi doesn't. The key is never logged or returned. */
export function setProviderKey(provider: string, key: string, dir = piDir()): void {
  if (!PI_PROVIDERS.some((p) => p.id === provider))
    throw new OfferError(`${provider} isn't one of pi's providers Radar sets up (${PI_PROVIDERS.map((p) => p.id).join(", ")})`);
  if (!key.trim() || /\s/.test(key.trim())) throw new OfferError("paste the key on its own: no spaces");
  const file = join(dir, "auth.json");
  const before = existsSync(file) ? readFileSync(file, "utf8") : null;
  const auth = readJson(file);
  auth[provider] = { type: "api_key", key: key.trim() };
  writePrivate(file, auth);
  const c = piCheck(provider);
  if (!c.ready) {
    if (before === null) writePrivate(file, {});
    else writeFileSync(file, before, { mode: 0o600 });
    throw new OfferError(`pi didn't accept it (${c.why}); nothing was changed. Try \`pi auth login ${provider} --api-key\` in a terminal.`);
  }
  discoveryCache.value = null;
}

/** Removes a hosted provider's saved key (what `pi auth logout` does). */
export function removeProviderKey(provider: string, dir = piDir()): void {
  const file = join(dir, "auth.json");
  const auth = readJson(file);
  if (!(provider in auth)) return;
  delete auth[provider];
  writePrivate(file, auth);
  discoveryCache.value = null;
}

export type ServerModel = { id: string; context: number; maxOut?: number };

/** Adds or replaces a server you run (OpenAI-compatible: Ollama, LM Studio, vLLM, llama.cpp, a proxy) in pi's
 *  models.json, keeping everything else in the file. Its models cost nothing. */
export function saveServer(
  s: { id: string; name: string; baseUrl: string; apiKey?: string | null; models: ServerModel[] },
  dir = piDir(),
): void {
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(s.id))
    throw new OfferError("a server's id is lowercase letters, digits and dashes (it's how routes name it: pi:<id>/<model>)");
  if (PI_PROVIDERS.some((p) => p.id === s.id)) throw new OfferError(`${s.id} is one of pi's hosted providers; give the server another id`);
  let url: URL;
  try {
    url = new URL(s.baseUrl);
  } catch {
    throw new OfferError(`${s.baseUrl} isn't a URL (e.g. http://127.0.0.1:11434/v1)`);
  }
  if (!/^https?:$/.test(url.protocol)) throw new OfferError("the server URL starts with http:// or https://");
  if (!s.models.length) throw new OfferError("choose at least one model the server has");
  for (const m of s.models)
    if (!m.id.trim() || !(m.context >= 4096))
      throw new OfferError(`${m.id || "a model"}: give its context window (4096 or more; 32768+ for real work)`);
  const file = join(dir, "models.json");
  const cur = readJson(file) as ModelsJson & Record<string, unknown>;
  const providers = { ...(cur.providers ?? {}) };
  providers[s.id] = {
    name: s.name || s.id,
    baseUrl: s.baseUrl.replace(/\/+$/, ""),
    api: "openai-completions",
    // A local server ignores the key, but pi needs one to offer its models.
    apiKey: s.apiKey?.trim() || "local",
    models: s.models.map((m) => ({
      id: m.id.trim(),
      name: m.id.trim(),
      contextWindow: m.context,
      maxTokens: m.maxOut ?? 8192,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    })),
  };
  writePrivate(file, { ...cur, providers });
  discoveryCache.value = null;
}

export function removeServer(id: string, dir = piDir()): void {
  const file = join(dir, "models.json");
  const cur = readJson(file) as ModelsJson & Record<string, unknown>;
  if (!cur.providers?.[id] || PI_PROVIDERS.some((p) => p.id === id)) throw new OfferError(`no server ${id} in pi's models.json`);
  const { [id]: _gone, ...rest } = cur.providers;
  writePrivate(file, { ...cur, providers: rest });
  discoveryCache.value = null;
}

/** Asks an OpenAI-compatible server which models it has (GET <baseUrl>/models). */
export async function probeServer(
  baseUrl: string,
  apiKey?: string | null,
): Promise<{ ok: true; models: string[] } | { ok: false; why: string }> {
  try {
    const r = await fetch(`${baseUrl.replace(/\/+$/, "")}/models`, {
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) return { ok: false, why: `the server answered ${r.status} ${r.statusText}` };
    const j = (await r.json()) as { data?: { id?: string }[]; models?: { name?: string; model?: string }[] };
    const models = [...(j.data ?? []).map((m) => m.id), ...(j.models ?? []).map((m) => m.model ?? m.name)].filter((x): x is string =>
      Boolean(x),
    );
    return models.length
      ? { ok: true, models: [...new Set(models)] }
      : { ok: false, why: "it answered, but listed no models (load or pull one first)" };
  } catch (e) {
    return { ok: false, why: `couldn't reach ${baseUrl}: ${(e as Error).message}` };
  }
}

export const forgetDiscovery = () => {
  discoveryCache.value = null;
};

/** How pi is logged in to a provider: an API key or an account (OAuth), read from the entry's type, never its key. */
export function piAuthKind(provider: string, dir = piDir()): "api_key" | "oauth" | null {
  const e = readJson(join(dir, "auth.json"))[provider] as { type?: string } | string | undefined;
  if (!e) return null;
  return typeof e === "object" && e.type === "oauth" ? "oauth" : "api_key";
}

type Routing = { data_collection?: "deny" | "allow"; [k: string]: unknown };
type OpenRouterEntry = { compat?: { openRouterRouting?: Routing; [k: string]: unknown }; [k: string]: unknown };

/** Whether pi asks OpenRouter, on every request, for providers that don't train on it (its openRouterRouting setting
 *  in models.json: data_collection "deny"). */
export function piOpenRouterPrivate(dir = piDir()): boolean {
  return (readModelsJson(dir).providers?.openrouter as OpenRouterEntry | undefined)?.compat?.openRouterRouting?.data_collection === "deny";
}

/** Turns pi's no-training routing for OpenRouter on or off, keeping everything else in models.json. Turned on with
 *  Radar's "never use models that may train" switch. */
export function setPiOpenRouterPrivate(on: boolean, dir = piDir()): void {
  const file = join(dir, "models.json");
  const cur = readJson(file) as { providers?: Record<string, OpenRouterEntry> } & Record<string, unknown>;
  const providers = { ...(cur.providers ?? {}) };
  const entry: OpenRouterEntry = { ...(providers.openrouter ?? {}) };
  const compat = { ...(entry.compat ?? {}) };
  const routing: Routing = { ...(compat.openRouterRouting ?? {}) };
  if (on) routing.data_collection = "deny";
  else delete routing.data_collection;
  if (Object.keys(routing).length) compat.openRouterRouting = routing;
  else delete compat.openRouterRouting;
  if (Object.keys(compat).length) entry.compat = compat;
  else delete entry.compat;
  if (Object.keys(entry).length) providers.openrouter = entry;
  else delete providers.openrouter;
  if (!on && !existsSync(file)) return;
  writePrivate(file, { ...cur, providers });
  discoveryCache.value = null;
}
