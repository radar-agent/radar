// Claude Code as a harness: your Claude subscription (or API key), Claude models. Radar's guardrails ride on Claude
// Code's hooks: PreToolUse, PostToolUse, UserPromptSubmit and Stop, all `radar hook …`, passed with --settings so nothing
// in your own ~/.claude is touched.
import { randomUUID } from "node:crypto";
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentEnvSpec } from "../lib/agent-env.ts";
import type { Config } from "../lib/config.ts";
import type { EffortLevel } from "../lib/effort.ts";
import { run } from "../lib/run.ts";
import { hookCommand } from "../lib/self.ts";
import { foldTranscript } from "./claude-transcript.ts";
import { TERMS } from "./data-use.ts";
import {
  type Harness,
  type HarnessAdapter,
  type InteractiveSpec,
  type KeyedConnection,
  type Ledger,
  type LedgerOpts,
  NO_USAGE,
  onPath,
  type RunResult,
  type RunSpec,
  type SessionMessage,
  type StreamCommand,
  specModel,
  type Tool,
  type Usage,
} from "./harness.ts";
import { chatMessage, chatParts, claudeHooks, effortArg, hubSecretOf, mappedTools, promptBox, runEnv, vaultConnectionEnv } from "./kit.ts";
import type { ConnectionStatus, Offer } from "./offers.ts";
import { Transcript } from "./transcript.ts";

/** Claude Code's login and model choice: what its environment may carry, and the credential scrub for what it starts. */
export const CLAUDE_ENV: AgentEnvSpec = {
  auth: /^(ANTHROPIC_[A-Z_]+|CLAUDE_[A-Z_]+|DISABLE_[A-Z_]+|AWS_PROFILE|AWS_REGION|AWS_DEFAULT_REGION|CLOUD_ML_REGION|VERTEX_REGION_[A-Z0-9_]+|GOOGLE_APPLICATION_CREDENTIALS|GOOGLE_CLOUD_PROJECT)$/,
  // Claude Code's own auto memory is off: what an agent learns goes in Radar's memory (`radar search`, notes, the
  // journal), where every harness reads it, not in ~/.claude/projects/…/memory, where only Claude Code would.
  set: { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
};
type ClaudeUsage = {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
};
type ModelUsage = { inputTokens?: number; outputTokens?: number; cacheReadInputTokens?: number; cacheCreationInputTokens?: number };

/** A run's tokens from its result: every model's (\`modelUsage\`), which counts subagents' requests; the result's own
 *  \`usage\` is the main thread's only, so it undercounted any run that started a subagent. */
export function resultUsage(u: ClaudeUsage | undefined, byModel: Record<string, unknown> | undefined, costUsd: number | undefined): Usage {
  const models = Object.values(byModel ?? {}) as ModelUsage[];
  if (models.length) {
    const sum = (k: keyof ModelUsage) => models.reduce((n, m) => n + (m[k] ?? 0), 0);
    return {
      input: sum("inputTokens"),
      output: sum("outputTokens"),
      cacheRead: sum("cacheReadInputTokens"),
      cacheWrite: sum("cacheCreationInputTokens"),
      costUsd: costUsd ?? 0,
    };
  }
  return {
    input: u?.input_tokens ?? 0,
    output: u?.output_tokens ?? 0,
    cacheRead: u?.cache_read_input_tokens ?? 0,
    cacheWrite: u?.cache_creation_input_tokens ?? 0,
    costUsd: costUsd ?? 0,
  };
}

/** The requests and tool calls of a session Claude Code ran in \`cwd\`, from its transcript (and its subagents'). */
export function claudeLedger(cwd: string, session: string, env: NodeJS.ProcessEnv = process.env, o: LedgerOpts = {}): Ledger | null {
  const dirs = [cwd];
  try {
    const real = realpathSync(cwd);
    if (real !== cwd) dirs.push(real);
  } catch {}
  for (const d of dirs) {
    const path = claudeTranscript(d, session, env);
    if (existsSync(path)) return foldTranscript(path, session, o);
  }
  return null;
}

/** Where Claude Code compacts on its own, when the person set it: CLAUDE_AUTOCOMPACT_PCT_OVERRIDE, a percentage of the
 *  window (Claude Code's own setting). Its default threshold isn't published or written anywhere Radar can read, so
 *  without the setting this says nothing and Insights falls back to where the ledger saw it compact. */
export function claudeAutoCompact(window: number, env: NodeJS.ProcessEnv = process.env): number | null {
  const pct = Number(env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE);
  return Number.isFinite(pct) && pct > 0 && pct <= 100 ? Math.round((window * pct) / 100) : null;
}

export const CLAUDE_EFFORTS: EffortLevel[] = ["low", "medium", "high", "xhigh", "max"];

/** Its connections: your subscription (an ANTHROPIC_API_KEY your shell exports withheld, so the plan pays), or the API
 *  on the vault's key. */
const CONNECTIONS: KeyedConnection[] = [
  { id: "subscription", auth: "subscription", withhold: ["ANTHROPIC_API_KEY"] },
  { id: "api", auth: "api-key", secret: "ANTHROPIC_API_KEY", keyVars: ["ANTHROPIC_API_KEY"] },
];

const TOOL_MAP: Record<Tool, string[]> = {
  read: ["Read"],
  write: ["Write"],
  edit: ["Edit", "MultiEdit"],
  bash: ["Bash"],
  grep: ["Grep"],
  find: ["Glob"],
  web: ["WebSearch", "WebFetch"],
  // claude.ai Artifacts: publish a page, read an artifact link, list them, reply to and watch comments, a page's
  // shared data. Comments and data are deferred tools, loaded through ToolSearch, so it comes with them. Claude Code
  // offers these only in an interactive session signed in to claude.ai (the lead's); a name it doesn't offer is
  // skipped, so listing them elsewhere is harmless.
  artifacts: ["Artifact", "ArtifactComments", "ArtifactData", "ArtifactCheck", "ToolSearch"],
};
const toolNames = (tools: Tool[]) => mappedTools(TOOL_MAP, tools);

/** The settings that route every tool call and every prompt through Radar, turn off Claude Code's own memory (Radar's
 * memory is the one every harness shares), and (unless you allow it) turn off its commit and PR attribution. */
export function claudeHookSettings(o: { attribution?: boolean } = {}): object {
  const cmd = (event: string) => ({ type: "command", command: hookCommand(event, "claude") });
  return {
    autoMemoryEnabled: false,
    ...(o.attribution ? {} : { attribution: false }),
    hooks: {
      PreToolUse: [{ matcher: "*", hooks: [cmd("pre-tool")] }],
      // A message for a running worker (radar tell) arrives after its next tool call.
      PostToolUse: [{ matcher: "*", hooks: [cmd("post-tool")] }],
      // A call that failed fires this instead: it still ended, so the silence watchdog stops waiting on it.
      PostToolUseFailure: [{ matcher: "*", hooks: [cmd("post-tool")] }],
      UserPromptSubmit: [{ hooks: [cmd("prompt")] }],
      // The lead never goes idle with news unread: what came in during its turn is handed to it as the turn ends.
      Stop: [{ hooks: [cmd("stop")] }],
    },
  };
}

export class ClaudeHarness implements Harness {
  readonly name = "claude" as const;
  private readonly cfg: Config;
  constructor(cfg: Config) {
    this.cfg = cfg;
  }

  available(): boolean {
    return onPath("claude");
  }

  private common(spec: {
    tools: Tool[];
    tier: RunSpec["tier"];
    model?: string | null;
    effort?: RunSpec["effort"];
    mcp?: RunSpec["mcp"];
  }): string[] {
    const tools = toolNames(spec.tools);
    // Only the servers Radar names (--strict-mcp-config ignores the person's own), each allowed as a whole server.
    const mcp = Object.keys(spec.mcp ?? {});
    const model = specModel(this.cfg, "claude", spec);
    return [
      "--tools",
      tools.join(","),
      ...(tools.length || mcp.length ? ["--allowedTools", ...tools, ...mcp.map((n) => `mcp__${n}`)] : []),
      ...(model ? ["--model", model] : []),
      // Claude Code's levels are low…max; off and minimal (pi's) mean its lowest.
      ...(spec.effort ? ["--effort", effortArg(CLAUDE_EFFORTS, spec.effort) as string] : []),
      "--strict-mcp-config",
      ...(mcp.length ? ["--mcp-config", JSON.stringify({ mcpServers: spec.mcp })] : []),
      "--settings",
      JSON.stringify(claudeHookSettings({ attribution: this.cfg.attribution })),
    ];
  }

  runHeadless(spec: RunSpec): RunResult {
    // A one-shot with no tools gets Radar's prompt as its whole system prompt (lean); with tools, Radar's prompt is
    // appended to Claude Code's, which carries the tool-use instructions.
    const sys = spec.tools.length ? ["--append-system-prompt", spec.system] : ["--system-prompt", spec.system];
    // A session of its own, kept like a worker's, so its requests and tool calls reach the usage ledger (ledger()).
    const session = randomUUID();
    const args = ["-p", "--output-format", "json", "--session-id", session, ...sys, ...this.common(spec)];
    const r = run("claude", args, {
      cwd: spec.cwd,
      input: spec.prompt,
      timeoutMs: spec.timeoutMs ?? 10 * 60_000,
      env: runEnv(CLAUDE_ENV, spec, this.cfg.agentEnvPass),
    });
    let out: {
      result?: string;
      is_error?: boolean;
      total_cost_usd?: number;
      subtype?: string;
      usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
      modelUsage?: Record<string, unknown>;
    } = {};
    try {
      out = JSON.parse(r.stdout);
    } catch {
      return {
        ok: false,
        text: "",
        usage: NO_USAGE,
        model: null,
        ms: r.ms,
        session,
        error: (r.stderr || r.stdout).trim().slice(0, 2000) || `claude exited ${r.status}`,
      };
    }
    return {
      ok: r.ok && !out.is_error,
      text: out.result ?? "",
      usage: resultUsage(out.usage, out.modelUsage, out.total_cost_usd),
      session,
      model: Object.keys(out.modelUsage ?? {})[0] ?? specModel(this.cfg, "claude", spec),
      ms: r.ms,
      ...(out.is_error ? { error: out.result ?? out.subtype } : {}),
    };
  }

  streamCommand(spec: InteractiveSpec): StreamCommand {
    const sysFile = join(spec.scratchDir, `${spec.role}.system.md`);
    writeFileSync(sysFile, spec.system);
    const argv = [
      "claude",
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--append-system-prompt-file",
      sysFile,
      ...this.common(spec),
    ];
    const tx = new Transcript({ cwd: spec.cwd, label: spec.label ?? spec.role });
    return {
      argv,
      input: spec.prompt,
      parse(line) {
        let ev: {
          type?: string;
          subtype?: string;
          session_id?: string;
          is_error?: boolean;
          parent_tool_use_id?: string | null;
          message?: {
            id?: string;
            usage?: { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
            content?:
              | string
              | {
                  type: string;
                  id?: string;
                  text?: string;
                  name?: string;
                  input?: Record<string, unknown>;
                  tool_use_id?: string;
                  content?: unknown;
                  is_error?: boolean;
                }[];
          };
          result?: string;
          total_cost_usd?: number;
          modelUsage?: Record<string, unknown>;
          usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
        };
        try {
          ev = JSON.parse(line);
        } catch {
          return { print: line };
        }
        const blocks = Array.isArray(ev.message?.content) ? ev.message.content : [];
        if (ev.type === "assistant") {
          const parts = blocks
            .map((b) =>
              b.type === "text" ? tx.say(b.text ?? "") : b.type === "tool_use" ? tx.tool(b.name ?? "?", b.input ?? {}, b.id) : null,
            )
            .filter(Boolean);
          // What the request was sent (exact at its start), for the live context; a subagent's isn't the worker's.
          const u = ev.message?.usage;
          const sent = u ? (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) : 0;
          const context = sent > 0 && !ev.parent_tool_use_id ? { context: { tokens: sent, id: ev.message?.id ?? null } } : {};
          return parts.length ? { print: parts.join("\n"), ...context } : sent > 0 && !ev.parent_tool_use_id ? context : null;
        }
        if (ev.type === "user") {
          // Tool results come back as the "user" turn: how each step went.
          const parts = blocks
            .filter((b) => b.type === "tool_result")
            .map((b) => tx.result(b.tool_use_id, b.content, b.is_error === true))
            .filter(Boolean);
          return parts.length ? { print: parts.join("\n") } : null;
        }
        if (ev.type === "system" && ev.subtype === "init" && ev.session_id) return { session: ev.session_id };
        if (ev.type === "result") {
          return {
            print: tx.end({ costUsd: ev.total_cost_usd, ok: !ev.is_error }),
            final: ev.result ?? "",
            ...(ev.is_error ? { error: (ev.result || "Claude reported an error with no message").slice(0, 500) } : {}),
            model: Object.keys(ev.modelUsage ?? {})[0],
            usage: resultUsage(ev.usage, ev.modelUsage, ev.total_cost_usd),
          };
        }
        return null;
      },
    };
  }

  ledger(cwd: string, session: string, o: LedgerOpts = {}): Ledger | null {
    const l = claudeLedger(cwd, session, o.env ?? process.env, o);
    return l ? { ...l, harness: this.name } : null;
  }

  interactiveCommand(spec: InteractiveSpec): string[] {
    const sysFile = join(spec.scratchDir, `${spec.role}.system.md`);
    writeFileSync(sysFile, spec.system);
    // Resuming keeps the conversation; the system prompt, settings and hooks are today's, as on any start. A prompt
    // goes in as the resumed conversation's next message (the lead's first message when it can't be typed into its
    // tab: src/lead/sessions.ts).
    const prompt = spec.prompt.trim() ? [spec.prompt] : [];
    if (spec.session?.resume)
      return ["claude", "--resume", spec.session.id, "--append-system-prompt-file", sysFile, ...this.common(spec), ...prompt];
    return [
      "claude",
      ...(spec.session ? ["--session-id", spec.session.id] : []),
      "--append-system-prompt-file",
      sysFile,
      ...this.common(spec),
      ...prompt,
    ];
  }
}

/** A line of Claude Code's transcript as a message: its chat lines (chatMessage), plus the system line an interactive
 *  session writes when a usage limit pauses it ("Usage limit reached · set to continue automatically at 2:10pm"). That
 *  pause is the agent down, though no model call failed and the process doesn't exit: read as a failed turn in Claude
 *  Code's words, so the lead's fallback moves on. Its other notes (the grace allowance before the pause, "Automatic
 *  continue stopped") aren't. */
export function claudeMessage(l: Record<string, unknown>): SessionMessage | null {
  if (l.type === "system" && l.subtype === "informational" && typeof l.content === "string" && /^usage limit reached\b/i.test(l.content))
    return { role: "assistant", text: l.content, failed: true };
  return chatMessage(l);
}

/** Where Claude Code keeps a conversation started in `cwd` (it can only be resumed while that file exists). */
export function claudeTranscript(cwd: string, id: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${id}.jsonl`);
}

/** Claude Code's models: the aliases it resolves to the newest of each (fable is claude-fable-5-2 today). */
export const CLAUDE_MODELS: { id: string; context: number }[] = [
  { id: "fable", context: 1_000_000 },
  { id: "opus", context: 1_000_000 },
  { id: "sonnet", context: 1_000_000 },
  { id: "haiku", context: 200_000 },
];

/** Claude Code: your Claude subscription (claude/subscription) or the API (claude/api, with a key in Radar's vault). */
export const claudeAdapter: HarnessAdapter = {
  name: "claude",
  label: "Claude Code",
  install: "https://claude.com/claude-code",
  // A few tokens on Haiku: past a usage limit Claude Code answers "You've hit your … limit" at once and exits 1.
  limitCheck: () => ({
    argv: ["claude", "-p", "--model", "haiku", "--max-turns", "1", "--tools", "", "--strict-mcp-config", "--output-format", "text"],
    input: "Reply with the single word OK.",
  }),
  docs: { support: "Maintained", blurb: "Your Claude subscription, or an Anthropic API key." },
  supports: { veto: "hard", steer: true, effort: true, cost: true, rateLimits: false, resume: true, background: true, mcp: true },
  notes: [],
  // Claude Code protects .claude/ itself: its Edit and Write tools ask there whatever the allow rules or a hook say,
  // and a worker has no one to answer, so the edit is refused. Radar's own rules still check the shell.
  workerNote:
    "Claude Code refuses its Edit and Write tools under `.claude/` (skills, agents, commands), even when the change is yours to make. To change a file there, write it with a shell command (a heredoc, or `perl -pi -e` for a one-line edit), then check the result.",
  efforts: CLAUDE_EFFORTS,
  // "You've hit your 5-hour limit · resets 3pm (America/Los_Angeles)", "…your weekly limit · resets Dec 3, 9am (UTC)";
  // an interactive session paused at a limit, "Usage limit reached · set to continue automatically at 2:10pm";
  // "Not logged in · Please run /login", an OAuth token that expired or was revoked.
  down: {
    limit: /hit your (?:[\w-]+ )*limit|usage limit reached · set to continue/i,
    login: /please run \/login|oauth token (?:has )?(?:expired|revoked)/i,
    resets: [
      /resets?\s+(?:at\s+)?(?:(?<mon>[a-z]{3})[a-z]*\.?\s+(?<day>\d{1,2}),?\s+(?:at\s+)?)?(?<h>\d{1,2})(?::(?<m>\d{2}))?\s*(?<ap>am|pm)(?:\s*\((?<tz>[^)]+)\))?/i,
      /continue automatically at\s+(?<h>\d{1,2})(?::(?<m>\d{2}))?\s*(?<ap>am|pm)(?:\s*\((?<tz>[^)]+)\))?/i,
    ],
  },
  connections: CONNECTIONS,
  env: CLAUDE_ENV,
  available: () => onPath("claude"),
  create: (cfg) => new ClaudeHarness(cfg),
  discover(o) {
    if (!onPath("claude"))
      return {
        status: { name: "claude", installed: false, ready: false, detail: `not installed: ${this.install}`, connections: [] },
        offers: [],
      };
    const r = run("claude", ["auth", "status"], { timeoutMs: 20_000, input: "" });
    let loggedIn = false;
    let method = "";
    try {
      const j = JSON.parse(r.stdout) as { loggedIn?: boolean; authMethod?: string };
      loggedIn = j.loggedIn === true;
      method = j.authMethod ?? "";
    } catch {}
    const v = run("claude", ["--version"], { timeoutMs: 10_000, input: "" }).stdout.trim().split(/\s/)[0];
    const apiKey = o.secrets.has("ANTHROPIC_API_KEY");
    const connections: ConnectionStatus[] = [
      {
        key: "claude/subscription",
        harness: "claude",
        id: "subscription",
        name: "Claude subscription",
        auth: "subscription",
        ready: loggedIn && method === "claude.ai",
        why: loggedIn
          ? method === "claude.ai"
            ? null
            : `Claude Code is logged in with ${method}, not a subscription`
          : "not logged in: run claude, then /login",
        custom: false,
        models: 0,
      },
      {
        key: "claude/api",
        harness: "claude",
        id: "api",
        name: "Anthropic API",
        auth: "api-key",
        ready: apiKey,
        why: apiKey ? null : "no key: radar secret set ANTHROPIC_API_KEY",
        custom: false,
        env: "ANTHROPIC_API_KEY",
        models: 0,
      },
    ];
    const offers: Offer[] = [];
    for (const cn of connections) {
      const ids = [...new Set([...CLAUDE_MODELS.map((m) => m.id), ...(o.extraModels[cn.key] ?? [])])];
      for (const id of ids)
        offers.push({
          route: `claude/${cn.id}/${id}`,
          harness: "claude",
          connectionKey: cn.key,
          connection: cn.id,
          provider: null,
          model: id,
          context: CLAUDE_MODELS.find((m) => m.id === id)?.context ?? null,
          maxOut: null,
          thinking: true,
          images: true,
          efforts: CLAUDE_EFFORTS,
          cost: null,
          custom: false,
        });
      cn.models = ids.length;
    }
    return {
      status: {
        name: "claude",
        installed: true,
        ready: connections.some((x) => x.ready),
        version: v,
        connections,
        detail: loggedIn
          ? `logged in${method ? ` (${method === "claude.ai" ? "your Claude subscription" : method})` : ""}`
          : "installed but not logged in: run claude, then /login",
      },
      offers,
    };
  },
  modelInfo: (r) => ({
    custom: false,
    efforts: CLAUDE_EFFORTS,
    cost: null,
    context: CLAUDE_MODELS.find((m) => m.id === r.model)?.context ?? null,
  }),
  modelArg: (r) => r.model,
  pickByDefault: () => false,
  hubSecret: (connection) => hubSecretOf(CONNECTIONS, connection),
  // On an API key, the key comes from Radar's vault; on your subscription, any key your shell exports is withheld so
  // it can't be used instead.
  connectionEnv: (c, r) => vaultConnectionEnv(c, "claude", CONNECTIONS, r.connection),
  // On a plan, its privacy setting decides; on the API, Anthropic's commercial terms (no training).
  dataUse: (r) => (r.connection === "api" ? { trains: "no", ...TERMS.anthropicApi } : { trains: "setting", ...TERMS.claudePlan }),
  legacyRoute: (model) =>
    model
      ? { harness: "claude", connection: "subscription", model, effort: null }
      : { harness: "claude", connection: null, model: null, effort: null },
  // Its transcript, under the id Radar starts it with (--session-id), in Claude Code's chat lines.
  sessionLog: { file: (cwd, o) => claudeTranscript(cwd, o.id, o.env), message: claudeMessage, parts: chatParts },
  autoCompact: (window, env) => claudeAutoCompact(window, env),
  // Claude Code's hook format is the one the kit speaks; a UserPromptSubmit hook's stdout is added to the prompt as is.
  // Its input box: `> ` inside a box, `Try "…"` while empty; Enter sends it.
  tui: promptBox(),
  hook: claudeHooks({ prompt: "stdout" }),
};
