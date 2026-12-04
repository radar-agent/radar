// Codex (OpenAI's coding agent) as a harness: your ChatGPT plan (codex/subscription), an OpenAI API key
// (codex/api), or OpenRouter (codex/openrouter). Radar's guardrails ride on Codex's hooks, passed on the command line
// (-c hooks.…), so nothing in your own ~/.codex is changed:
//   - PreToolUse: every shell command and every file patch goes to `radar hook pre-tool --harness codex`, which denies
//     with Codex's own format. A patch is checked once per file it touches.
//   - PostToolUse: a message for a running worker (radar tell) arrives after its next tool call.
//   - UserPromptSubmit: the lead's briefing rides on your message.
//   - Stop: what came in during the lead's turn is handed to it as the turn ends, so it never goes idle with it unread.
// Codex's sandbox: read-only for roles that change nothing, a second wall behind the hook. Roles that change code run
// without it, like Claude Code and pi: its workspace-write mode keeps every .git read-only, so a worker can't commit in
// its checkout (one that tried wrote to main through the clone instead, which the policy now refuses). Codex documents
// its hooks as "a useful guardrail, not a complete enforcement boundary": hosted tools (its web search) aren't hooked,
// so Radar turns web search off unless a role uses the web, and a hook that times out lets the call run.
// Your Codex config: headless runs skip it (--ignore-user-config). The interactive app (the lead) rejects that flag
// and reads it, so what would change where the work goes is pinned on the command line: the model provider, and each
// of your own MCP servers switched off by name (the rest still applies there, e.g. your default model when Radar names
// none). Auth comes from CODEX_HOME (your login) either way.
import { closeSync, existsSync, openSync, readdirSync, readSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentEnvSpec } from "../lib/agent-env.ts";
import type { Config } from "../lib/config.ts";
import type { EffortLevel } from "../lib/effort.ts";
import { run } from "../lib/run.ts";
import { hookCommand } from "../lib/self.ts";
import { nowMs, systemZone } from "../lib/time.ts";
import { openRouterDataUse, TERMS } from "./data-use.ts";
import {
  type Harness,
  type HarnessAdapter,
  type InteractiveSpec,
  type KeyedConnection,
  NO_USAGE,
  onPath,
  type RunResult,
  type RunSpec,
  type SessionMessage,
  type SessionPart,
  type StreamCommand,
  specModel,
  type Tool,
  type Usage,
} from "./harness.ts";
import { claudeHooks, effortArg, foldStream, headlessFromStream, hubSecretOf, promptBox, runEnv, vaultConnectionEnv } from "./kit.ts";
import { type ConnectionStatus, type Offer, piModelInfo } from "./offers.ts";
import { Transcript } from "./transcript.ts";

/** Codex's login: CODEX_HOME (where its ChatGPT login lives) and the key variables a connection sets. (Not
 *  OPENAI_BASE_URL: codex-cli 0.172 ignores it, `codex exec` included; a base URL is a provider's, set on the command
 *  line: model_providers.) */
export const CODEX_ENV: AgentEnvSpec = { auth: /^(CODEX_HOME|CODEX_API_KEY|OPENAI_API_KEY)$/ };
/** Codex's effort levels (model_reasoning_effort); a model may have fewer. Its "ultra" (with delegation) isn't used. */
export const CODEX_EFFORTS: EffortLevel[] = ["low", "medium", "high", "xhigh", "max"];

/** The variable a third-party provider's key travels in: Codex reads it (env_key) and keeps it out of the agent's shell. */
const KEY_VAR = "RADAR_CODEX_KEY";
/** Its connections, where each one's key comes from (Radar's vault) and the variables it travels in. On the plan, any
 *  key your shell exports is withheld. On an OpenAI key: CODEX_API_KEY for `codex exec`, and KEY_VAR for the
 *  interactive app's provider (OPENAI_KEYED), which reads no key from its environment. On OpenRouter: KEY_VAR, for
 *  Radar's provider. */
const CONNECTIONS: (KeyedConnection & { name: string; auth: ConnectionStatus["auth"]; provider?: { base_url: string } })[] = [
  { id: "subscription", name: "ChatGPT plan", auth: "subscription", withhold: ["CODEX_API_KEY", "OPENAI_API_KEY"] },
  {
    id: "api",
    name: "OpenAI API",
    auth: "api-key",
    secret: "OPENAI_API_KEY",
    keyVars: ["CODEX_API_KEY", KEY_VAR],
    withhold: ["OPENAI_API_KEY"],
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    auth: "api-key",
    secret: "OPENROUTER_API_KEY",
    keyVars: [KEY_VAR],
    withhold: ["CODEX_API_KEY", "OPENAI_API_KEY"],
    provider: { base_url: "https://openrouter.ai/api/v1" },
  },
];
/** An OpenAI key in the interactive app: it reads no key from its environment (CODEX_API_KEY is `codex exec`'s alone;
 *  OPENAI_API_KEY only pre-fills its sign-in screen), only its own login, so a codex/api lead would run on your ChatGPT
 *  plan. A provider of Radar's, pointed at OpenAI with the key in KEY_VAR, makes it the key (codex-cli 0.172). */
const OPENAI_KEYED = { id: "openai-api", base_url: "https://api.openai.com/v1" };

/** A TOML value for a -c override. JSON strings are TOML basic strings. */
export function toml(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(toml).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined)
      .map(([k, x]) => `${/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k)}=${toml(x)}`)
      .join(",")}}`;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(String(v));
}
const set = (key: string, v: unknown) => ["-c", `${key}=${toml(v)}`];

const hookCmd = (event: string) => [{ matcher: ".*", hooks: [{ type: "command", command: hookCommand(event, "codex"), timeout: 60 }] }];

/** The files a Codex patch touches, as Radar's write and edit calls (`*** Add File:` is a write; update, delete and
 *  move are edits of each path named). */
export function patchCalls(patch: string): { name: string; input: Record<string, unknown> }[] {
  const out: { name: string; input: Record<string, unknown> }[] = [];
  for (const m of patch.matchAll(/^\*\*\* (Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gm)) {
    const path = (m[2] ?? m[3] ?? "").trim();
    if (path) out.push({ name: m[1] === "Add" ? "Write" : "Edit", input: { file_path: path } });
  }
  return out.length ? out : [{ name: "Edit", input: { file_path: "" } }];
}

/** Sums `turn.completed` usage. Codex counts cached input inside input_tokens; Radar keeps them apart. */
function addUsage(u: Usage, x: { input_tokens?: number; cached_input_tokens?: number; output_tokens?: number }): void {
  const cached = x.cached_input_tokens ?? 0;
  u.input += Math.max(0, (x.input_tokens ?? 0) - cached);
  u.cacheRead += cached;
  u.output += x.output_tokens ?? 0;
}
/** Codex reports tokens, not dollars: priced from the catalog when the model has a known price (OpenRouter's), cache
 *  reads at a tenth of the input price. A subscription costs nothing per run. */
function price(u: Usage, cost: { input: number; output: number } | null): number {
  return cost ? (u.input * cost.input + u.cacheRead * cost.input * 0.1 + u.output * cost.output) / 1_000_000 : 0;
}

type CodexItem = {
  id?: string;
  type?: string;
  text?: string;
  command?: string;
  aggregated_output?: string;
  exit_code?: number | null;
  status?: string;
  message?: string;
  changes?: { path?: string; kind?: string }[];
  server?: string;
  tool?: string;
  query?: string;
  error?: { message?: string } | string;
};
type CodexEvent = {
  type?: string;
  item?: CodexItem;
  usage?: { input_tokens?: number; cached_input_tokens?: number; output_tokens?: number };
  error?: { message?: string };
  message?: string;
  thread_id?: string;
};

/** Reads `codex exec --json`, for a worker's tab and a headless run alike. Items of type "error" are Codex's warnings
 *  (fallback model metadata, the hook-trust notice); a top-level error or a failed turn is the run's, unless a turn
 *  completes after it (Codex reports each retry, "Reconnecting... 1/5", as a top-level error): the last turn decides. */
export function codexParser(tx: Transcript, cost: { input: number; output: number } | null): StreamCommand["parse"] {
  const usage: Usage = { ...NO_USAGE };
  let last = "";
  return (line) => {
    let ev: CodexEvent;
    try {
      ev = JSON.parse(line);
    } catch {
      return /^Reading additional input/.test(line) ? null : { print: line };
    }
    const it = ev.item;
    if (ev.type === "item.started" && it?.type === "command_execution")
      return { print: tx.tool("bash", { command: it.command ?? "" }, it.id) };
    if (ev.type === "item.completed" && it) {
      if (it.type === "agent_message" && it.text?.trim()) {
        last = it.text;
        return { print: tx.say(it.text) ?? undefined, final: it.text };
      }
      if (it.type === "command_execution")
        return {
          print: tx.result(it.id, it.aggregated_output ?? "", (it.exit_code ?? 0) !== 0 || it.status === "failed", "bash") ?? undefined,
        };
      if (it.type === "file_change")
        return {
          print:
            (it.changes ?? []).map((ch) => tx.tool(ch.kind === "add" ? "write" : "edit", { file_path: ch.path ?? "" })).join("\n") ||
            undefined,
        };
      if (it.type === "mcp_tool_call") return { print: tx.tool(`mcp__${it.server}__${it.tool}`, {}) };
      if (it.type === "web_search") return { print: tx.tool("websearch", { query: it.query ?? "" }) };
      return null;
    }
    // A completed turn clears an error before it (a retry that recovered): the last turn's outcome decides.
    if (ev.type === "turn.completed") {
      if (ev.usage) addUsage(usage, ev.usage);
      usage.costUsd = price(usage, cost);
      return { print: tx.end({ costUsd: usage.costUsd, ok: true }), usage: { ...usage }, final: last, error: "" };
    }
    if (ev.type === "turn.failed" || (ev.type === "error" && ev.message)) {
      const why = ev.error?.message ?? ev.message ?? "the turn failed";
      return { print: `\x1b[31m✗ ${why}\x1b[0m`, error: why };
    }
    return null;
  };
}

/** The final text, usage and error from `codex exec --json` (codexParser), and the thread it ran as. */
export function parseCodexEvents(jsonl: string): { text: string; usage: Usage; error: string | null; thread: string | null } {
  const f = foldStream(jsonl, codexParser(new Transcript(), null));
  const started = jsonl.split("\n").find((l) => /"type":"thread\.started"/.test(l));
  return { text: f.text, usage: f.usage, error: f.error, thread: started ? (/"thread_id":"([^"]+)"/.exec(started)?.[1] ?? null) : null };
}

/** Where Codex writes a conversation: $CODEX_HOME/sessions/<yyyy>/<mm>/<dd>/rollout-<local time>-<thread id>.jsonl,
 *  its first line the session's meta (when it began, in which cwd). Verified with codex-cli 0.172 (a signed-out
 *  `codex exec` with a temp CODEX_HOME); `--ephemeral` runs write none. The interactive app takes no session id of
 *  Radar's, so the lead's log is the first one begun in `cwd` since it started. */
export function codexSessionFile(cwd: string, o: { since?: number; env?: NodeJS.ProcessEnv } = {}): string | null {
  const root = join(o.env?.CODEX_HOME || join(homedir(), ".codex"), "sessions");
  if (o.since === undefined || !existsSync(root)) return null;
  const since = o.since - 2000;
  const cwds = new Set([cwd]);
  try {
    cwds.add(realpathSync(cwd));
  } catch {}
  // Its folders are dated by the machine's clock; the UTC date too, in case Radar's clock and Codex's read zones apart.
  const pad = (n: number) => String(n).padStart(2, "0");
  const days = new Set<string>();
  for (let t = Math.max(since, nowMs() - 31 * 86_400_000) - 86_400_000; t <= nowMs() + 86_400_000; t += 86_400_000)
    for (const z of [systemZone(t), "UTC"]) {
      const d = Temporal.Instant.fromEpochMilliseconds(t).toZonedDateTimeISO(z);
      days.add(join(String(d.year), pad(d.month), pad(d.day)));
    }
  let best: { file: string; at: number } | null = null;
  for (const day of days) {
    const dir = join(root, day);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!/^rollout-.*\.jsonl$/.test(name)) continue;
      const file = join(dir, name);
      try {
        if (statSync(file).mtimeMs < since) continue;
        const meta = rolloutMeta(file);
        if (!meta || meta.at < since || !cwds.has(meta.cwd)) continue;
        if (!best || meta.at < best.at) best = { file, at: meta.at };
      } catch {}
    }
  }
  return best?.file ?? null;
}

/** When a rollout's session began and in which cwd, from its first line (which carries Codex's whole system prompt, so
 *  only its start is read). */
function rolloutMeta(file: string): { at: number; cwd: string } | null {
  const fd = openSync(file, "r");
  const buf = Buffer.alloc(64 * 1024);
  const n = readSync(fd, buf, 0, buf.length, 0);
  closeSync(fd);
  const head = buf.subarray(0, n).toString("utf8").split("\n")[0] ?? "";
  if (!/"type":"session_meta"/.test(head)) return null;
  const str = (key: string) => {
    const m = new RegExp(`"${key}":"((?:[^"\\\\]|\\\\.)*)"`).exec(head);
    return m ? (JSON.parse(`"${m[1]}"`) as string) : null;
  };
  const cwd = str("cwd");
  try {
    return cwd ? { at: Temporal.Instant.from(str("timestamp") ?? "").epochMilliseconds, cwd } : null;
  } catch {
    return null;
  }
}

type RolloutPayload = {
  type?: string;
  role?: string;
  content?: { type?: string; text?: string }[];
  error?: { message?: string } | null;
  internal_chat_message_metadata_passthrough?: { content_item_kinds?: string[] };
};

/** A message in a Codex rollout: a `response_item` message from the person or the model, or a turn that ended in a
 *  failed model call (`event_msg` task_complete with an error, "unexpected status 401 Unauthorized…", as codex-cli
 *  0.172 writes it). Codex's own context rides as user messages too (the environment, AGENTS.md): only what the person
 *  typed (content kind user.text) is theirs. */
export function codexMessage(l: Record<string, unknown>): SessionMessage | null {
  const p = (l.payload ?? null) as RolloutPayload | null;
  if (!p || typeof p !== "object") return null;
  if (l.type === "event_msg" && p.type === "task_complete")
    return p.error?.message ? { role: "assistant", text: p.error.message, failed: true } : null;
  if (l.type !== "response_item" || p.type !== "message" || (p.role !== "user" && p.role !== "assistant")) return null;
  const kinds = p.internal_chat_message_metadata_passthrough?.content_item_kinds;
  if (p.role === "user" && Array.isArray(kinds) && !kinds.includes("user.text")) return null;
  return {
    role: p.role,
    text: (Array.isArray(p.content) ? p.content : []).map((c) => (typeof c?.text === "string" ? c.text : "")).join(""),
    failed: false,
  };
}

/** Everything a Codex rollout line carries for showing the conversation: its messages (as codexMessage reads them),
 *  each `function_call` or `custom_tool_call` (arguments as JSON text, or the patch itself) and its `…_output`. */
export function codexParts(l: Record<string, unknown>): SessionPart[] {
  const m = codexMessage(l);
  if (m) return m.text.trim() ? [{ kind: "text", role: m.role, text: m.text, ...(m.failed ? { failed: true } : {}) }] : [];
  const p = (l.payload ?? null) as {
    type?: string;
    name?: string;
    arguments?: unknown;
    input?: unknown;
    call_id?: string;
    output?: unknown;
  } | null;
  if (l.type !== "response_item" || !p || typeof p !== "object" || !p.call_id) return [];
  if (p.type === "function_call" || p.type === "custom_tool_call") {
    let input: Record<string, unknown> = {};
    const raw = p.arguments ?? p.input;
    if (typeof raw === "string") {
      try {
        const v = JSON.parse(raw) as unknown;
        input = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : { input: raw };
      } catch {
        input = { input: raw };
      }
    } else if (raw && typeof raw === "object") input = raw as Record<string, unknown>;
    return [{ kind: "call", id: p.call_id, name: String(p.name ?? "?"), input }];
  }
  if (p.type === "function_call_output" || p.type === "custom_tool_call_output") {
    const o = p.output as unknown;
    const text =
      typeof o === "string"
        ? o
        : o && typeof o === "object" && typeof (o as { content?: unknown }).content === "string"
          ? (o as { content: string }).content
          : JSON.stringify(o ?? "");
    const failed = o && typeof o === "object" && (o as { success?: unknown }).success === false;
    return [{ kind: "result", id: p.call_id, text, error: Boolean(failed) }];
  }
  return [];
}

export class CodexHarness implements Harness {
  readonly name = "codex" as const;
  private readonly cfg: Config;
  private readonly listMcp: McpLister;
  /** `listMcp`: how your own MCP servers are listed for the interactive app (listOwnMcp runs `codex mcp list`); tests
   *  pass their own, so building a command never starts the real CLI. */
  constructor(cfg: Config, o: { listMcp?: McpLister } = {}) {
    this.cfg = cfg;
    this.listMcp = o.listMcp ?? listOwnMcp;
  }

  available(): boolean {
    return onPath("codex");
  }

  /** Flags every Codex start shares: the connection, model, effort, Radar's instructions and hooks, the sandbox. The
   *  model provider is always pinned, so a config.toml the run does read (the interactive app's) can't swap it. */
  private common(
    spec: Pick<RunSpec, "tools" | "tier" | "model" | "effort" | "connection" | "mcp" | "system" | "cwd" | "env">,
    interactive = false,
  ): string[] {
    const writes = spec.tools.some((t: Tool) => t === "write" || t === "edit" || t === "bash");
    const model = specModel(this.cfg, "codex", spec);
    const conn = CONNECTIONS.find((c) => c.id === (spec.connection ?? "subscription"));
    // OpenAI's own provider for the plan and for a key in `codex exec`; Radar's for a third party, and for a key in the
    // interactive app (OPENAI_KEYED).
    const keyed = conn?.provider
      ? { id: conn.id, base_url: conn.provider.base_url }
      : interactive && conn?.id === "api"
        ? OPENAI_KEYED
        : null;
    const effort = effortArg(CODEX_EFFORTS, spec.effort);
    // A service's MCP servers, in Codex's shape: a URL, or a command with its arguments and environment. A hosted
    // server that signs in with a header from Radar's vault (headersHelper) is left out: Codex has no helper to fetch
    // it, and its only other ways (a static header, an environment variable) would put the secret on the command line
    // or in the agent's environment. OAuth servers work (codex mcp login <name>, once); local servers start as usual.
    const mcp = Object.fromEntries(
      Object.entries(spec.mcp ?? {})
        .filter(([, s]) => !s.headersHelper)
        .map(([n, s]) => [n, s.url ? { url: s.url } : { command: s.command, args: s.args, env: s.env }]),
    ) as Record<string, unknown>;
    return [
      "--dangerously-bypass-hook-trust", // the hooks are Radar's own, passed here: nothing to review
      ...set("hooks.PreToolUse", hookCmd("pre-tool")),
      ...set("hooks.PostToolUse", hookCmd("post-tool")),
      ...set(
        "hooks.UserPromptSubmit",
        hookCmd("prompt").map((h) => ({ hooks: h.hooks })),
      ),
      ...set(
        "hooks.Stop",
        hookCmd("stop").map((h) => ({ hooks: h.hooks })),
      ),
      ...set("developer_instructions", spec.system),
      ...(model ? ["-m", model] : []),
      ...(effort ? set("model_reasoning_effort", effort) : []),
      ...(keyed
        ? [
            ...set("model_provider", keyed.id),
            ...set(`model_providers.${keyed.id}`, { name: conn?.name, base_url: keyed.base_url, env_key: KEY_VAR, wire_api: "responses" }),
          ]
        : set("model_provider", "openai")),
      ...set("web_search", spec.tools.includes("web") ? "live" : "disabled"),
      ...set("approval_policy", "never"), // Radar's hook decides; nothing waits on a prompt
      ...set("shell_environment_policy.exclude", [KEY_VAR, "CODEX_API_KEY", "OPENAI_API_KEY"]),
      ...(Object.keys(mcp).length ? set("mcp_servers", mcp) : []),
      "-s",
      writes ? "danger-full-access" : "read-only",
    ];
  }

  /** `codex exec`, read by codexParser: a worker's stream, and a headless run through the kit. */
  private exec(spec: RunSpec | InteractiveSpec, label: string): StreamCommand {
    const cost = codexAdapter.modelInfo({
      harness: "codex",
      connection: spec.connection ?? "subscription",
      model: specModel(this.cfg, "codex", spec),
      effort: null,
    }).cost;
    return {
      argv: ["codex", "exec", "--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", ...this.common(spec), "-"],
      input: spec.prompt,
      parse: codexParser(new Transcript({ cwd: spec.cwd, label }), cost),
      quiet: /^Reading additional input from stdin/,
    };
  }

  runHeadless(spec: RunSpec): RunResult {
    return headlessFromStream(this.exec(spec, spec.role), {
      cwd: spec.cwd,
      timeoutMs: spec.timeoutMs,
      env: runEnv(CODEX_ENV, spec, this.cfg.agentEnvPass),
      model: specModel(this.cfg, "codex", spec),
    });
  }

  streamCommand(spec: InteractiveSpec): StreamCommand {
    return this.exec(spec, spec.label ?? spec.role);
  }

  /** The interactive app, as close to `codex exec`'s isolation as it allows: it rejects --ignore-user-config, so the provider is pinned
   *  (common) and your own MCP servers are switched off one by one (ownMcpOff). --no-daemon: the session runs in this
   *  process, with the environment Radar gave it (the role and ticket its hooks read, the connection's key), never in
   *  a shared background server started with another environment. */
  interactiveCommand(spec: InteractiveSpec): string[] {
    writeFileSync(join(spec.scratchDir, `${spec.role}.system.md`), spec.system);
    return [
      "codex",
      "--no-daemon",
      ...this.common(spec, true),
      ...ownMcpOff(spec.cwd, Object.keys(spec.mcp ?? {}), this.listMcp),
      ...(spec.prompt.trim() ? [spec.prompt] : []),
    ];
  }
}

/** Lists your own MCP servers' names, or null when it can't. */
export type McpLister = (cwd: string) => unknown[] | null;

/** Your own MCP servers, as Codex resolves them (`codex mcp list --json`: your config.toml and a trusted project's). */
export const listOwnMcp: McpLister = (cwd) => {
  const r = run("codex", ["mcp", "list", "--json"], { cwd, timeoutMs: 20_000, input: "" });
  try {
    const j = JSON.parse(r.stdout) as unknown;
    return Array.isArray(j) ? j.map((s) => (s as { name?: unknown } | null)?.name) : [];
  } catch {
    return null;
  }
};

/** Your own MCP servers, each switched off by name, except one Radar passes itself. An `mcp_servers` table on the
 *  command line merges into yours rather than replacing it, so this is the only way to leave them out when the config
 *  is read (codex-cli 0.172). If Codex can't list them, none is switched off. */
export function ownMcpOff(cwd: string, radar: string[], list: McpLister = listOwnMcp): string[] {
  const names = list(cwd) ?? [];
  // Codex's server names are letters, digits, - and _: anything else can't be named in a -c key path.
  return [...new Set(names)]
    .filter((n): n is string => typeof n === "string" && /^[A-Za-z0-9_-]+$/.test(n) && !radar.includes(n))
    .flatMap((n) => set(`mcp_servers.${n}.enabled`, false));
}

/** Codex's models, from its own catalog (`codex debug models`): the ones it lists, with their effort levels. */
function codexModels(): { id: string; context: number | null; efforts: EffortLevel[]; api: boolean }[] {
  const r = run("codex", ["debug", "models"], { timeoutMs: 30_000, input: "" });
  try {
    const j = JSON.parse(r.stdout) as {
      models?: {
        slug: string;
        visibility?: string;
        supported_in_api?: boolean;
        context_window?: number;
        supported_reasoning_levels?: { effort: string }[];
      }[];
    };
    return (j.models ?? [])
      .filter((m) => m.visibility !== "hide")
      .map((m) => ({
        id: m.slug,
        context: m.context_window ?? null,
        api: m.supported_in_api !== false,
        efforts: CODEX_EFFORTS.filter((e) => (m.supported_reasoning_levels ?? []).some((x) => x.effort === e)),
      }));
  } catch {
    return [];
  }
}

let catalog: { at: number; models: ReturnType<typeof codexModels> } | null = null;

export const codexAdapter: HarnessAdapter = {
  name: "codex",
  label: "Codex",
  install: "npm i -g @openai/codex, then codex login",
  docs: { support: "Maintained", blurb: "Your ChatGPT plan, an OpenAI key, or OpenRouter." },
  supports: { veto: "hard", steer: true, effort: true, cost: false, rateLimits: false, resume: false, background: false, mcp: true },
  notes: [
    "Codex calls its hooks a guardrail rather than a complete boundary: read-only roles also run in its read-only sandbox (roles that write run without one, held by Radar's hook alone), and its web search (not hooked) is off unless a role uses the web",
    "Codex reports tokens, not dollars: OpenRouter runs are priced from the catalog, ChatGPT-plan runs count as free",
  ],
  efforts: CODEX_EFFORTS,
  // codex-cli 0.172's own words: "You've hit your usage limit. … or try again at 9:41 PM." (a later day: "Try again at
  // Dec 4th, 2026 9:41 PM", the machine's clock); "Your access token could not be refreshed … Please log out and sign
  // in again."
  down: {
    limit: /you've hit your usage limit/i,
    login: /access token could not be refreshed|sign in again/i,
    resets: [
      /try again at\s+(?:(?<mon>[a-z]{3})[a-z]*\.?\s+(?<day>\d{1,2})(?:st|nd|rd|th)?,?\s+(?:(?<year>\d{4})\s+)?)?(?<h>\d{1,2}):(?<m>\d{2})\s*(?<ap>am|pm)/i,
    ],
  },
  connections: CONNECTIONS,
  env: CODEX_ENV,
  available: () => onPath("codex"),
  create: (cfg) => new CodexHarness(cfg),
  discover(o) {
    if (!onPath("codex"))
      return {
        status: { name: "codex", installed: false, ready: false, detail: `not installed: ${this.install}`, connections: [] },
        offers: [],
      };
    const login = run("codex", ["login", "status"], { timeoutMs: 20_000, input: "" });
    const said = `${login.stdout}\n${login.stderr}`;
    const chatgpt = /logged in using chatgpt/i.test(said);
    const v = run("codex", ["--version"], { timeoutMs: 10_000, input: "" }).stdout.trim().split(/\s/).at(-1);
    const models = codexModels();
    catalog = { at: nowMs(), models };
    const offers: Offer[] = [];
    const connections: ConnectionStatus[] = CONNECTIONS.map((c) => {
      const ready = c.secret ? o.secrets.has(c.secret) : chatgpt;
      const ids = c.provider
        ? (o.extraModels[`codex/${c.id}`] ?? [])
        : [...new Set([...models.filter((m) => c.id !== "api" || m.api).map((m) => m.id), ...(o.extraModels[`codex/${c.id}`] ?? [])])];
      for (const id of ids) {
        const m = models.find((x) => x.id === id);
        const info = c.provider ? piModelInfo(c.id, id) : null;
        offers.push({
          route: `codex/${c.id}/${id}`,
          harness: "codex",
          connectionKey: `codex/${c.id}`,
          connection: c.id,
          provider: null,
          model: id,
          context: m?.context ?? info?.context ?? null,
          maxOut: null,
          thinking: true,
          images: true,
          efforts: m?.efforts ?? CODEX_EFFORTS,
          cost: info?.cost ?? null,
          custom: false,
        });
      }
      return {
        key: `codex/${c.id}`,
        harness: "codex",
        id: c.id,
        name: c.name,
        auth: c.auth,
        ready,
        custom: false,
        models: ids.length,
        ...(c.secret ? { env: c.secret } : {}),
        why: ready ? null : c.secret ? `no key: radar secret set ${c.secret}` : "not logged in with ChatGPT: run codex login",
      };
    });
    return {
      status: {
        name: "codex",
        installed: true,
        ready: connections.some((c) => c.ready),
        version: v,
        connections,
        detail: chatgpt ? "logged in with your ChatGPT plan" : "installed; not logged in with ChatGPT",
      },
      offers,
    };
  },
  modelInfo(r) {
    if (r.connection === "openrouter") return { ...piModelInfo("openrouter", r.model), efforts: CODEX_EFFORTS };
    const m = catalog?.models.find((x) => x.id === r.model);
    return { custom: false, efforts: m?.efforts ?? CODEX_EFFORTS, cost: null, context: m?.context ?? null };
  },
  modelArg: (r) => r.model,
  // A ChatGPT plan's setting decides; the API's terms don't train; on OpenRouter, your account's privacy setting does
  // (Codex can't send OpenRouter's per-request routing).
  dataUse(r) {
    if (r.connection === "api") return { trains: "no", ...TERMS.openaiApi };
    if (r.connection === "openrouter") return openRouterDataUse(r.model, false);
    return { trains: "setting", ...TERMS.chatgptPlan };
  },
  // OpenRouter lists hundreds of models: you pick (radar models add codex/openrouter <model>).
  pickByDefault: (connection) => connection === "openrouter",
  hubSecret: (connection) => hubSecretOf(CONNECTIONS, connection),
  connectionEnv: (c, r) => vaultConnectionEnv(c, "codex", CONNECTIONS, r.connection ?? "subscription"),
  legacyRoute: (model) => ({ harness: "codex", connection: model ? "subscription" : null, model: model || null, effort: null }),
  // Its rollouts: found by when the lead started (it takes no session id of Radar's), so the lead switches when a turn
  // fails on a limit or a lost login; it can't resume one (resume: false).
  sessionLog: { file: (cwd, o) => codexSessionFile(cwd, o), message: codexMessage, parts: codexParts },
  // Claude Code's hook format, which Codex follows; a prompt's addition goes in hookSpecificOutput. A patch is
  // checked once per file it touches.
  // Its input box: `› ` above the footer; Enter sends it.
  tui: promptBox(),
  hook: claudeHooks({
    prompt: "context",
    split: (name, input) => (name === "apply_patch" ? patchCalls(String(input.command ?? "")) : null),
  }),
};
