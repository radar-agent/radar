// pi as a harness: a minimal agent runtime (under 1k tokens of its own prompt) that talks to any model provider.
// Radar's guardrails ride on a pi extension shipped with the app (defaults/harness/pi/radar-guard.ts), which sends
// every tool call and every typed prompt to the same `radar hook …` entry point Claude Code uses.
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEnvSpec } from "../../lib/agent-env.ts";
import type { Config } from "../../lib/config.ts";
import { EFFORT_LEVELS } from "../../lib/effort.ts";
import { APP_DEFAULTS } from "../../lib/home.ts";
import { type DataUse, openRouterDataUse, TERMS } from "../data-use.ts";
import {
  type Harness,
  type HarnessAdapter,
  type InteractiveSpec,
  type Ledger,
  type LedgerOpts,
  NO_USAGE,
  onPath,
  type RunResult,
  type RunSpec,
  type StreamCommand,
  type StreamEvent,
  specModel,
  type Tool,
  type Usage,
} from "../harness.ts";
import { chatMessage, chatParts, effortArg, foldStream, headlessFromStream, mappedTools, promptBox, runEnv } from "../kit.ts";
import { isHosted, localLaunch, mapServers, proxyLaunch } from "../mcp.ts";
import { discoverPi, PI_PROVIDERS, piAuthKind, piModelInfo, piOpenRouterPrivate } from "../offers.ts";
import { readTelemetry, telemetryDir, telemetryLedger } from "../telemetry.ts";
import { Transcript } from "../transcript.ts";
import { PI_TELEMETRY, piSessionLedger } from "./telemetry.ts";

/** Whether a pi provider may train on what it's sent: its terms, or the account it's logged in with. */
export function piDataUse(connection: string | null, model: string | null, custom: boolean): DataUse {
  if (custom) return { trains: "no", ...TERMS.ownServer };
  if (!connection || connection === "default") return { trains: "unknown", ...TERMS.unknown("pi's default provider") };
  const account = piAuthKind(connection) === "oauth";
  switch (connection) {
    case "openrouter":
      return openRouterDataUse(model, piOpenRouterPrivate());
    case "anthropic":
      return account ? { trains: "setting", ...TERMS.claudePlan } : { trains: "no", ...TERMS.anthropicApi };
    case "openai":
      return account ? { trains: "setting", ...TERMS.chatgptPlan } : { trains: "no", ...TERMS.openaiApi };
    case "openai-codex":
      return { trains: "setting", ...TERMS.chatgptPlan };
    case "google":
      return { trains: "setting", ...TERMS.gemini };
    default:
      return { trains: "unknown", ...TERMS.unknown(PI_PROVIDERS.find((p) => p.id === connection)?.name ?? connection) };
  }
}

/** pi's login and provider keys: what its environment may carry (pi has no credential scrub of its own). */
export const PI_ENV: AgentEnvSpec = {
  auth: /^(PI_[A-Z_]+|ANTHROPIC_API_KEY|ANTHROPIC_OAUTH_TOKEN|OPENAI_API_KEY|AZURE_OPENAI_[A-Z_]+|GEMINI_API_KEY|GROQ_API_KEY|CEREBRAS_API_KEY|XAI_API_KEY|OPENROUTER_API_KEY|MISTRAL_API_KEY|ZAI_API_KEY|AWS_PROFILE|AWS_REGION)$/,
};

export const PI_GUARD = join(APP_DEFAULTS, "harness", "pi", "radar-guard.ts");
/** Radar's MCP client for pi (pi itself starts with --no-mcp): loaded only when a run has servers. */
export const PI_MCP = join(APP_DEFAULTS, "harness", "pi", "radar-mcp.ts");
/** Radar's usage extension (defaults/harness/pi/radar-usage.ts): each request, tool call, compaction and cache
 *  refresh, written to the session's telemetry file. */
export const PI_USAGE = join(APP_DEFAULTS, "harness", "pi", "radar-usage.ts");

/** The servers in the shape pi's MCP extension starts them: everything over stdio, a hosted server through Radar's
 *  proxy. A server that signs in with OAuth in the harness is left out: pi has no sign-in of its own for one. pi lists
 *  a server's tools as it loads, so one Radar signs in to mid-session has them from pi's next session. */
export function piServers(mcp: RunSpec["mcp"]) {
  return mapServers(mcp, (name, s) => (isHosted(s) ? (s.auth === "oauth" ? null : proxyLaunch(name)) : localLaunch(name, s)));
}

/** The arguments that load the MCP extension with these servers, the list written in `dir`; none without servers. */
function mcpArgs(mcp: RunSpec["mcp"], dir: string): string[] {
  const servers = piServers(mcp);
  if (!Object.keys(servers).length) return [];
  const file = join(dir, "radar-mcp.json");
  writeFileSync(file, JSON.stringify(servers));
  return ["--extension", PI_MCP, "--radar-mcp", file];
}

const TOOL_MAP: Record<Tool, string[]> = {
  read: ["read", "ls"],
  write: ["write"],
  edit: ["edit"],
  bash: ["bash"],
  grep: ["grep"],
  find: ["find"],
  web: [], // pi has no built-in web tools; a role that needs the web uses bash (curl) under the policy engine
  artifacts: [], // claude.ai Artifacts are Claude Code's
};
const toolNames = (tools: Tool[]) => mappedTools(TOOL_MAP, tools);
/** The tool Radar's pi extension registers for a shaped reply (RunSpec.reply): held to the schema in
 *  RADAR_REPLY_SCHEMA, and ending the run when called. */
export const PI_REPLY_TOOL = "submit_reply";
const PI_EFFORTS = [...EFFORT_LEVELS];

type PiMessage = {
  role?: string;
  content?: string | { type: string; text?: string }[];
  usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };
  model?: string;
  stopReason?: string;
  errorMessage?: string;
};

/** A line of pi's stream that is itself a failure (pi's own, not a model call's): a top-level `{"type":"error"}`, or an
 *  `error` with no message. Its words, else null. */
export function piLineError(ev: { type?: string; message?: unknown; error?: unknown }): string | null {
  if (ev.type !== "error" && !(ev.error && !ev.message)) return null;
  const e = ev.error ?? (typeof ev.message === "string" ? ev.message : null);
  return e == null
    ? "error"
    : typeof e === "string"
      ? e
      : (e as { message?: unknown }).message
        ? String((e as { message?: unknown }).message)
        : JSON.stringify(e);
}

/** Reads pi's `--mode json` event stream, for a worker's tab and a headless run alike: each step as it happens, the
 *  usage summed over its messages, the last thing it said. A failed model call (a bad model id, no credits, a provider's
 *  rate limit) ends a message with stopReason "error" while pi itself exits 0; a later message that succeeds clears it. */
export function piParser(tx: Transcript): StreamCommand["parse"] {
  const usage: Usage = { ...NO_USAGE };
  let last = "";
  return (line) => {
    let ev: {
      type?: string;
      toolName?: string;
      toolCallId?: string;
      args?: Record<string, unknown>;
      result?: unknown;
      isError?: boolean;
      message?: PiMessage;
      error?: unknown;
      id?: unknown;
    };
    try {
      ev = JSON.parse(line);
    } catch {
      return { print: line };
    }
    const failed = piLineError(ev);
    if (failed) return { print: `\x1b[31m✗ ${failed}\x1b[0m`, error: failed };
    // The session header: the id its telemetry is filed under (radar-usage.ts).
    if (ev.type === "session" && typeof ev.id === "string") return { session: ev.id };
    // A compaction's summary is a model call of its own, outside the messages.
    const compacted = ev.type === "compaction_end" ? (ev.result as { usage?: PiMessage["usage"] } | undefined)?.usage : undefined;
    if (compacted) {
      const u = compacted;
      usage.input += u.input ?? 0;
      usage.output += u.output ?? 0;
      usage.cacheRead += u.cacheRead ?? 0;
      usage.cacheWrite += u.cacheWrite ?? 0;
      usage.costUsd += u.cost?.total ?? 0;
      return { usage: { ...usage } };
    }
    if (ev.type === "tool_execution_start" && ev.toolName === PI_REPLY_TOOL) return { reply: ev.args ?? {} };
    if (ev.type === "tool_execution_start") return { print: tx.tool(ev.toolName ?? "?", ev.args ?? {}, ev.toolCallId) };
    if (ev.type === "tool_execution_end") {
      const r = tx.result(ev.toolCallId, ev.result, ev.isError === true, ev.toolName);
      return r ? { print: r } : null;
    }
    if (ev.type === "message_end" && ev.message?.role === "assistant") {
      const m = ev.message;
      usage.input += m.usage?.input ?? 0;
      usage.output += m.usage?.output ?? 0;
      usage.cacheRead += m.usage?.cacheRead ?? 0;
      usage.cacheWrite += m.usage?.cacheWrite ?? 0;
      usage.costUsd += m.usage?.cost?.total ?? 0;
      // Its model, and what the request was sent, for the live context (src/usage/live-context.ts).
      const sent = (m.usage?.input ?? 0) + (m.usage?.cacheRead ?? 0) + (m.usage?.cacheWrite ?? 0);
      const model: Pick<StreamEvent, "model" | "context"> = {
        ...(m.model ? { model: m.model } : {}),
        ...(sent > 0 ? { context: { tokens: sent, id: null } } : {}),
      };
      if (m.stopReason === "error") {
        const why = m.errorMessage ?? "the model call failed";
        return { print: `\x1b[31m✗ ${why}\x1b[0m`, error: why, usage: { ...usage }, ...model };
      }
      const parts =
        typeof m.content === "string" ? [m.content] : (m.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
      const text = parts.join("");
      if (text.trim()) last = text;
      return {
        print: (text.trim() && tx.say(text)) || undefined,
        usage: { ...usage },
        ...model,
        error: "",
        ...(text.trim() ? { final: text } : {}),
      };
    }
    if (ev.type === "agent_end") return { print: tx.end({ costUsd: usage.costUsd }), final: last, usage: { ...usage } };
    return null;
  };
}

/** The final assistant text, summed usage, model and failure from pi's `--mode json` event stream. */
export function parsePiEvents(jsonl: string): { text: string; usage: Usage; model: string | null; error: string | null } {
  const f = foldStream(jsonl, piParser(new Transcript()));
  return { text: f.text, usage: f.usage, model: f.model, error: f.error };
}

export class PiHarness implements Harness {
  readonly name = "pi" as const;
  private readonly cfg: Config;
  constructor(cfg: Config) {
    this.cfg = cfg;
  }

  available(): boolean {
    return onPath("pi");
  }

  private common(
    spec: {
      tools: Tool[];
      tier: RunSpec["tier"];
      model?: string | null;
      effort?: RunSpec["effort"];
      mcp?: RunSpec["mcp"];
      reply?: RunSpec["reply"];
      env?: RunSpec["env"];
    },
    dir: string | null,
  ): string[] {
    // --tools is pi's whole selection, applied after extensions load, their tools included: Radar's MCP servers' tools
    // and the reply tool are named in it when they're wanted.
    const servers = dir ? Object.keys(piServers(spec.mcp)) : [];
    const tools = [...toolNames(spec.tools), ...servers.map((s) => `mcp__${s}__*`), ...(spec.reply ? [PI_REPLY_TOOL] : [])];
    const model = specModel(this.cfg, "pi", spec);
    return [
      ...(tools.length ? ["--tools", tools.join(",")] : ["--no-tools"]),
      "--extension",
      PI_GUARD,
      "--extension",
      PI_USAGE,
      "--radar-telemetry",
      telemetryDir(this.name, { ...process.env, ...spec.env }),
      "--no-mcp",
      ...(dir ? mcpArgs(spec.mcp, dir) : []),
      ...(model ? ["--model", model] : []),
      ...(spec.effort ? ["--thinking", effortArg(PI_EFFORTS, spec.effort) as string] : []),
    ];
  }

  runHeadless(spec: RunSpec): RunResult {
    // A headless run has no scratch folder: the reply's schema (RADAR_REPLY_SCHEMA, read by the extension) and the MCP
    // server list go in one of its own, removed when the run ends.
    const dir = spec.reply || Object.keys(piServers(spec.mcp)).length ? mkdtempSync(join(tmpdir(), "radar-pi-")) : null;
    try {
      if (dir && spec.reply) writeFileSync(join(dir, "schema.json"), JSON.stringify(spec.reply));
      const run = dir && spec.reply ? { ...spec, env: { ...spec.env, RADAR_REPLY_SCHEMA: join(dir, "schema.json") } } : spec;
      return this.headless(run, dir);
    } finally {
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  }

  private headless(spec: RunSpec, dir: string | null): RunResult {
    const argv = [
      "pi",
      "--mode",
      "json",
      "--no-session",
      "--no-context-files",
      "--no-skills",
      "--system-prompt",
      spec.system,
      ...this.common(spec, dir),
      spec.prompt,
    ];
    return headlessFromStream(
      { argv, parse: piParser(new Transcript({ cwd: spec.cwd, label: spec.role })) },
      {
        cwd: spec.cwd,
        timeoutMs: spec.timeoutMs,
        env: runEnv(PI_ENV, spec, this.cfg.agentEnvPass),
        model: specModel(this.cfg, "pi", spec),
      },
    );
  }

  streamCommand(spec: InteractiveSpec): StreamCommand {
    const sysFile = join(spec.scratchDir, `${spec.role}.system.md`);
    writeFileSync(sysFile, spec.system);
    return {
      argv: ["pi", "--mode", "json", "--no-session", "--append-system-prompt", sysFile, ...this.common(spec, spec.scratchDir), spec.prompt],
      parse: piParser(new Transcript({ cwd: spec.cwd, label: spec.label ?? spec.role })),
    };
  }

  /** A session's requests and tool calls: from Radar's extension (PI_TELEMETRY), else from pi's own session file. */
  ledger(cwd: string, session: string, o: LedgerOpts = {}): Ledger | null {
    const env = o.env ?? process.env;
    const t = readTelemetry(this.name, session, env);
    if (t?.length) return telemetryLedger(session, t, this.name);
    const file = piSessionFile(cwd, session, env);
    const l = file ? piSessionLedger(file, session) : null;
    return l ? { ...l, harness: this.name } : null;
  }

  interactiveCommand(spec: InteractiveSpec): string[] {
    const sysFile = join(spec.scratchDir, `${spec.role}.system.md`);
    writeFileSync(sysFile, spec.system);
    // A chosen session id lets Radar find the conversation's file (the lead's fallback reads it: src/lead/fallback.ts).
    return [
      "pi",
      "--append-system-prompt",
      sysFile,
      ...(spec.session ? ["--session-id", spec.session.id] : []),
      ...this.common(spec, spec.scratchDir),
      ...(spec.prompt.trim() ? [spec.prompt] : []),
    ];
  }
}

/** Where pi writes a session's conversation: <timestamp>_<id>.jsonl in its per-directory folder. */
export function piSessionFile(cwd: string, id: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const dir = join(
    env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"),
    "sessions",
    `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`,
  );
  if (!existsSync(dir)) return null;
  const f = readdirSync(dir).find((n) => n.endsWith(`_${id}.jsonl`));
  return f ? join(dir, f) : null;
}

/** pi: any model provider (pi/openrouter, pi/openai…) and servers you run (pi/ollama, pi/<yours>). */
export const piAdapter: HarnessAdapter = {
  name: "pi",
  label: "pi",
  install: "npm i -g @earendil-works/pi-coding-agent, then pi auth login",
  docs: { support: "Maintained", blurb: "Any provider: OpenRouter, OpenAI, Google and more, or a model you run yourself." },
  // Its own MCP is off (--no-mcp); Radar's servers come through Radar's extension (radar-mcp.ts).
  supports: {
    veto: "hard",
    steer: true,
    effort: true,
    cost: true,
    rateLimits: false,
    resume: false,
    background: false,
    mcp: true,
    reply: true,
    // pi reads images with its read tool; it has no web tools (a role uses curl under the policy engine).
    abilities: { images: true },
  },
  notes: ["a provider key your shell exports reaches the agent's shell (pi has no scrub); keys saved through Radar or pi auth don't"],
  efforts: PI_EFFORTS,
  env: PI_ENV,
  available: () => onPath("pi"),
  create: (cfg) => new PiHarness(cfg),
  discover(o) {
    if (!onPath("pi"))
      return {
        status: { name: "pi", installed: false, ready: false, detail: `not installed: ${this.install}`, providers: [], connections: [] },
        offers: [],
      };
    return discoverPi(o);
  },
  modelInfo: (r) => piModelInfo(r.connection, r.model),
  modelArg: (r) => (r.model ? `${r.connection}/${r.model}` : null),
  dataUse: (r, o) => piDataUse(r.connection, r.model, o.custom),
  // Hosted catalogs list hundreds of models: you pick. A server you run lists what it has: all of them.
  pickByDefault: (connection, custom) => connection !== "default" && !custom,
  connectionEnv: () => ({}),
  // pi's keys live in pi's own file on the machine that runs it, and its servers are that machine's.
  hubSecret: () => null,
  legacyRoute(model) {
    if (!model) return { harness: "pi", connection: null, model: null, effort: null };
    const [conn, ...m] = model.split("/");
    return { harness: "pi", connection: conn as string, model: m.join("/") || null, effort: null };
  },
  // Its conversation, under the id Radar starts it with (--session-id), in the chat lines Claude Code writes too.
  sessionLog: { file: (cwd, o) => piSessionFile(cwd, o.id, o.env), message: chatMessage, parts: chatParts },
  tui: promptBox(),
  telemetry: PI_TELEMETRY,
  hook: {
    calls: (p) => [{ name: String(p.tool ?? "?"), input: (p.input ?? {}) as Record<string, unknown> }],
    deny: (reason) => JSON.stringify({ block: true, reason }),
    // pi's guard extension steers a waiting message in after this turn's tool calls.
    allow: (steer) => (steer ? JSON.stringify({ steer }) : ""),
    postTool: () => "",
    // Its guard extension calls post-tool from pi's tool_result, which fires for every call that ran.
    toolEnds: true,
    prompt: (add) => JSON.stringify(add ? { text: add } : {}),
    // pi's guard extension asks when a run settles and while idle, and sends the news in itself.
    stop: (news) => JSON.stringify(news ? { text: news } : {}),
    steerOn: "pre-tool",
  },
};
