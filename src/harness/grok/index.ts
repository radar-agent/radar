// Grok Build (`grok`) as a harness. Signed in with Cursor (`grok login --device-auth`, then Cursor), it reaches the
// models your Cursor plan offers: Grok, and Claude, GPT and Gemini too, on Cursor's usage rather than theirs, so it's a
// fallback when another connection hits its limit. Almost everything here is a description; the parts it shares with
// the other harnesses come from src/harness/kit.ts.
//
// Radar's guardrails ride on Grok Build's hooks, which follow Claude Code's format. They're loaded per run from a
// plugin directory Radar writes (`--plugin-dir`: for that process only, trusted, and only its hooks load), so nothing
// in your own ~/.grok is read for them or changed. The PreToolUse hook fails closed: if Radar can't answer (or can't
// start at all: the command exits 2), the call doesn't run. Grok Build discards what a prompt hook adds, so a ruling hint for the lead arrives with its next tool
// call or as its turn ends, with the news (src/hook/hook.ts).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEnvSpec } from "../../lib/agent-env.ts";
import type { Config } from "../../lib/config.ts";
import type { EffortLevel } from "../../lib/effort.ts";
import { run } from "../../lib/run.ts";
import { hookCommand } from "../../lib/self.ts";
import { nowMs } from "../../lib/time.ts";
import {
  type Harness,
  type HarnessAdapter,
  type InteractiveSpec,
  type Ledger,
  type LedgerOpts,
  type LedgerRequest,
  NO_USAGE,
  onPath,
  type RunResult,
  type RunSpec,
  type StreamCommand,
  specModel,
  type TypedLine,
  type Usage,
} from "../harness.ts";
import {
  claudeHooks,
  claudeName,
  effortArg,
  harnessTools,
  headlessFromStream,
  promptBox,
  renameKeys,
  runEnv,
  type ToolAliases,
} from "../kit.ts";
import type { ConnectionStatus, Offer } from "../offers.ts";
import { Transcript } from "../transcript.ts";

const NAME = "grok";
/** Its own login lives in GROK_HOME; an xAI key in the shell would switch it from your sign-in to the key. */
export const GROK_ENV: AgentEnvSpec = { auth: /^GROK_HOME$/, set: { GROK_DISABLE_AUTOUPDATER: "1", XAI_API_KEY: "" } };
export const GROK_EFFORTS: EffortLevel[] = ["low", "medium", "high"];

/** Its tools, as the Claude Code tools they are (its own docs map them the same way). */
export const GROK_TOOLS: ToolAliases = {
  run_terminal_command: "Bash",
  read_file: "Read",
  write: "Write",
  search_replace: "Edit",
  Delete: "Write",
  grep: "Grep",
  glob: "Glob",
  list_dir: "LS",
  web_search: "WebSearch",
  web_fetch: "WebFetch",
  todo_write: "TodoWrite",
};
/** The ids `--tools` takes, where they differ from the name the model (and so a hook, and the stream) sees. Grok Build
 *  2.0.9 warns that `--tools run_terminal_command` "names no tool, so other tools stay available": the allowlist
 *  would hold nothing back. (`--disallowed-tools` takes either spelling.) */
const TOOL_IDS: Record<string, string> = { run_terminal_command: "run_terminal_cmd" };
const toolId = (name: string) => TOOL_IDS[name] ?? name;
/** The allowlist for a role with no tools: Grok Build has no empty one (`--tools ""` or a name of no tool leaves every
 *  tool available), so it gets only its own to-do list, which touches nothing outside the session. */
const NO_TOOLS = "todo_write";
/** Input keys of its tools, as Claude Code's. */
const KEYS = { target_file: "file_path", target_directory: "path" };
/** Tools a role never gets: the ones Radar can't see into (subagents, MCP dispatch) or has no use for. */
const NEVER = [
  "spawn_subagent",
  "search_tool",
  "use_tool",
  "send_feedback",
  "ask_user_question",
  "exit_plan_mode",
  "image_gen",
  "image_edit",
  "image_to_video",
  "reference_to_video",
];

/** The plugin directory carrying Radar's hooks: Claude Code's hooks.json format, each `radar hook <event>`. */
export function hookPlugin(dir: string): string {
  const cmd = (event: string, extra: object = {}) => ({ hooks: [{ type: "command", command: hookCommand(event, NAME), ...extra }] });
  mkdirSync(join(dir, "hooks"), { recursive: true });
  writeFileSync(join(dir, "plugin.json"), `${JSON.stringify({ name: "radar", version: "1.0.0", description: "Radar's guardrails" })}\n`);
  writeFileSync(
    join(dir, "hooks", "hooks.json"),
    `${JSON.stringify(
      {
        hooks: {
          // Fails closed, twice over: if Radar can't run at all, the command exits 2, which Grok Build reads as a deny
          // whatever else the entry says (hookCommand); and `failClosed` denies on any failed run (a timeout, a crash).
          PreToolUse: [cmd("pre-tool", { timeout: 60, failClosed: true })],
          PostToolUse: [cmd("post-tool", { timeout: 30 })],
          UserPromptSubmit: [cmd("prompt", { timeout: 30 })],
          Stop: [cmd("stop", { timeout: 30 })],
        },
      },
      null,
      2,
    )}\n`,
  );
  return dir;
}
/** For headless runs, which have no scratch directory: one plugin per process. */
let shared: string | null = null;
const sharedDir = () => (shared ??= mkdtempSync(join(tmpdir(), "radar-grok-")));

/** Grok Build's `streaming-json`: text and thinking as deltas, each tool call and its update, usage per request, and an
 *  `end` with the totals and the session's id. */
type GrokEvent = {
  type?: string;
  data?: string;
  toolCallId?: string;
  toolName?: string;
  status?: string | null;
  rawInput?: Record<string, unknown>;
  content?: { type?: string; content?: { text?: string } }[];
  usage?: GrokUsage;
  stopReason?: string;
  sessionId?: string;
  error?: unknown;
  message?: string;
  modelUsage?: Record<string, unknown>;
};
type GrokUsage = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
const toUsage = (u: GrokUsage): Usage => ({
  input: u.input_tokens ?? 0,
  output: u.output_tokens ?? 0,
  cacheRead: u.cache_read_input_tokens ?? 0,
  cacheWrite: u.cache_creation_input_tokens ?? 0,
  costUsd: 0,
});

/** Reads Grok Build's stream for a worker's tab (and a headless run, through the kit). */
export function grokParser(tx: Transcript): (line: string) => ReturnType<StreamCommand["parse"]> {
  let said = "";
  let last = "";
  const flush = () => {
    const t = said;
    said = "";
    if (t.trim()) last = t;
    return t.trim() ? tx.say(t) : null;
  };
  return (line) => {
    let ev: GrokEvent;
    try {
      ev = JSON.parse(line);
    } catch {
      return line.trim() ? { print: line } : null;
    }
    if (ev.type === "text") {
      said += ev.data ?? "";
      return null;
    }
    if (ev.type === "tool_call") {
      const before = flush();
      const name = claudeName(GROK_TOOLS, ev.toolName ?? "?");
      const call = tx.tool(name, renameKeys(ev.rawInput ?? {}, KEYS), ev.toolCallId);
      return { print: [before, call].filter(Boolean).join("\n") };
    }
    if (ev.type === "tool_call_update" && (ev.status === "completed" || ev.status === "failed")) {
      const text = (ev.content ?? [])
        .map((c) => c.content?.text ?? "")
        .filter(Boolean)
        .join("\n");
      return { print: tx.result(ev.toolCallId, text, ev.status === "failed") ?? undefined };
    }
    if (ev.type === "end") {
      const before = flush();
      const usage = ev.usage ? toUsage(ev.usage) : { ...NO_USAGE };
      const model = Object.keys(ev.modelUsage ?? {})[0];
      const ok = ev.stopReason === "end_turn";
      const why = ok
        ? undefined
        : `grok stopped (${ev.stopReason ?? "unknown"})${ev.error ? `: ${typeof ev.error === "string" ? ev.error : JSON.stringify(ev.error)}` : ""}`;
      return {
        print: [before, tx.end({ ok })].filter(Boolean).join("\n"),
        usage,
        final: last,
        ...(ev.sessionId ? { session: ev.sessionId } : {}),
        ...(model ? { model } : {}),
        ...(why ? { error: why } : {}),
      };
    }
    if (ev.type === "error") {
      const why = ev.message ?? (typeof ev.error === "string" ? ev.error : JSON.stringify(ev.error ?? "error"));
      return { print: `\x1b[31m✗ ${why}\x1b[0m`, error: why };
    }
    return null;
  };
}

/** Where Grok Build keeps a session's usage report: $GROK_HOME/agent-host/sessions/<id>/usage.json (GROK_HOME defaults to
 *  ~/.grok). One entry per turn, written as each turn ends. Checked with Grok Build 2.0.9: a turn's inputTokens include
 *  its cache reads (its stream's input_tokens don't); its reasoningTokens are part of its outputTokens. */
export function grokUsageFile(session: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(env.GROK_HOME || join(homedir(), ".grok"), "agent-host", "sessions", session.replace(/[^A-Za-z0-9_-]/g, ""), "usage.json");
}
type GrokTurn = {
  turnNumber?: number;
  endedAt?: string;
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  cacheCreationTokens?: number;
  modelCalls?: number;
  primaryModelId?: string;
};

/** A session's usage ledger from Grok Build's own report (grokUsageFile): one row per turn (grain `turn`: a turn is
 *  its modelCalls requests, which the report doesn't split), each by token class, at the turn's end. No tool calls and
 *  no window split: the report has neither. Turns are reported once ended, so every one is settled. Null when the
 *  session has no report. */
export function grokLedger(session: string, env: NodeJS.ProcessEnv = process.env): Ledger | null {
  const file = grokUsageFile(session, env);
  if (!existsSync(file)) return null;
  let turns: GrokTurn[];
  try {
    turns = ((JSON.parse(readFileSync(file, "utf8")) as { turns?: GrokTurn[] }).turns ?? []).filter((t) => t && typeof t === "object");
  } catch {
    return null;
  }
  const requests: LedgerRequest[] = turns.flatMap((t, i) => {
    let at: number;
    try {
      at = Temporal.Instant.from(String(t.endedAt)).epochMilliseconds;
    } catch {
      return [];
    }
    const cacheRead = t.cachedReadTokens ?? 0;
    const cacheWrite = t.cacheCreationTokens ?? 0;
    const input = Math.max(0, (t.inputTokens ?? 0) - cacheRead - cacheWrite);
    return [
      {
        seq: t.turnNumber ?? i + 1,
        parentTool: null,
        at,
        ms: null,
        ttftMs: null,
        model: t.primaryModelId ?? null,
        input,
        cacheRead,
        cacheWrite,
        output: t.outputTokens ?? 0,
        // A turn's tokens add up its requests: its window is their average.
        context: Math.round((input + cacheRead + cacheWrite) / Math.max(1, t.modelCalls ?? 1)),
        tools: 0,
        compacted: false,
      },
    ];
  });
  return { session, harness: NAME, grain: "turn", requests, tools: [] };
}

export class GrokHarness implements Harness {
  readonly name = NAME;
  private readonly cfg: Config;
  constructor(cfg: Config) {
    this.cfg = cfg;
  }

  available(): boolean {
    return onPath("grok");
  }

  /** Flags every start shares: Radar's hooks and instructions, the model and effort, and the role's tools. Its own
   *  permission prompts are off (Radar's hook is the veto; deny rules and hooks still apply), and so are its memory
   *  (Radar's is the one every harness shares) and subagents (their calls would be out of Radar's sight). */
  private common(spec: Pick<RunSpec, "tools" | "tier" | "model" | "effort" | "system">, plugin: string): string[] {
    const model = specModel(this.cfg, NAME, spec);
    const tools = harnessTools(GROK_TOOLS, spec.tools);
    // Its levels are low…high: xhigh and max reach it as high, off and minimal as low.
    const effort = effortArg(GROK_EFFORTS, spec.effort);
    return [
      "--plugin-dir",
      plugin,
      "--rules",
      spec.system,
      ...(model ? ["--model", model] : []),
      ...(effort ? ["--effort", effort] : []),
      // Always an explicit allowlist, so a tool Radar doesn't know (one a new Grok Build adds) is never given: the
      // policy would judge it "other" and let it run. A role with none gets only the to-do list, and the tools Radar
      // knows are refused too, in case the allowlist were ever ignored.
      "--tools",
      (tools.length ? tools.map(toolId) : [NO_TOOLS]).join(","),
      "--disallowed-tools",
      [
        ...NEVER,
        ...(tools.length
          ? []
          : Object.keys(GROK_TOOLS)
              .filter((n) => n !== NO_TOOLS)
              .map(toolId)),
      ].join(","),
      ...(spec.tools.includes("web") ? [] : ["--disable-web-search"]),
      "--always-approve",
      "--no-memory",
      "--no-subagents",
    ];
  }

  private stream(spec: RunSpec | InteractiveSpec, dir: string, label?: string): StreamCommand {
    const prompt = join(dir, `${spec.role}.${process.pid}.${nowMs()}.prompt.md`);
    writeFileSync(prompt, spec.prompt);
    const tx = new Transcript({ cwd: spec.cwd, label: label ?? spec.role });
    return {
      argv: [
        "grok",
        "--prompt-file",
        prompt,
        "--output-format",
        "streaming-json",
        ...this.common(spec, hookPlugin(join(dir, "grok-plugin"))),
      ],
      parse: grokParser(tx),
    };
  }

  runHeadless(spec: RunSpec): RunResult {
    return headlessFromStream(this.stream(spec, sharedDir()), {
      cwd: spec.cwd,
      env: runEnv(GROK_ENV, spec, this.cfg.agentEnvPass),
      timeoutMs: spec.timeoutMs,
      model: specModel(this.cfg, NAME, spec),
    });
  }

  streamCommand(spec: InteractiveSpec): StreamCommand {
    return this.stream(spec, spec.scratchDir, spec.label);
  }

  /** Its usage report, by turn (grokLedger): workers' runs and the lead's sessions alike, by the session's id. */
  ledger(_cwd: string, session: string, o: LedgerOpts = {}): Ledger | null {
    return grokLedger(session, o.env ?? process.env);
  }

  interactiveCommand(spec: InteractiveSpec): string[] {
    // A new conversation under Radar's id (`--session-id`), so the lead's note names the session whose usage report is
    // folded (src/usage/lead.ts). It can't resume yet (supports.resume), so a resume starts fresh, under no id.
    const id = spec.session && !spec.session.resume ? ["--session-id", spec.session.id] : [];
    return [
      "grok",
      ...id,
      ...this.common(spec, hookPlugin(join(spec.scratchDir, "grok-plugin"))),
      ...(spec.prompt.trim() ? [spec.prompt] : []),
    ];
  }
}

/** Where Grok Build keeps what was typed into its sessions started in `cwd`: one JSON line per prompt
 *  (`{timestamp, session_id, prompt, is_bash}`), in $GROK_HOME/sessions/<the folder, URL-encoded>/prompt_history.jsonl. */
export function grokPromptHistory(cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(env.GROK_HOME || join(homedir(), ".grok"), "sessions", encodeURIComponent(cwd), "prompt_history.jsonl");
}

/** An ISO timestamp in ms, or null when it doesn't parse. */
function whenOf(v: unknown): number | null {
  try {
    return typeof v === "string" ? Temporal.Instant.from(v).epochMilliseconds : null;
  } catch {
    return null;
  }
}

/** What was typed into Grok Build's sessions in `cwd` since `since`, oldest first: a shell line (`!`) as typed. */
export function grokTyped(cwd: string, o: { since: number; env?: NodeJS.ProcessEnv }): TypedLine[] {
  const f = grokPromptHistory(cwd, o.env);
  if (!existsSync(f)) return [];
  const out: TypedLine[] = [];
  for (const line of readFileSync(f, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const p = JSON.parse(line) as { timestamp?: string; prompt?: unknown; is_bash?: boolean };
      const at = whenOf(p.timestamp);
      if (at === null || at < o.since || typeof p.prompt !== "string" || !p.prompt.trim()) continue;
      out.push({ at, text: p.is_bash ? `!${p.prompt}` : p.prompt });
    } catch {}
  }
  return out.sort((a, b) => a.at - b.at);
}

/** What Grok Build says about its sign-in and models (`grok models`): who you're signed in with, and the models. */
export function parseGrokModels(out: string): { login: string | null; models: string[] } {
  const login = /logged in with ([\w-]+(?:\.[\w-]+)*)/i.exec(out)?.[1]?.toLowerCase() ?? null;
  const models = [...out.matchAll(/^\s*[-*]\s+(\S+)/gm)].map((m) => m[1] as string);
  return { login, models };
}
/** The connection is who you signed in with: your Cursor plan, or Grok's own. */
const connectionOf = (login: string | null) => (login && /cursor/.test(login) ? "cursor" : "subscription");

export const grokAdapter: HarnessAdapter = {
  name: NAME,
  label: "Grok Build",
  install: "curl -fsSL https://x.ai/cli/install.sh | bash, then grok login --device-auth (sign in with Cursor to use your Cursor plan)",
  docs: { support: "Community", blurb: "Your Cursor plan (Grok, Claude, GPT and Gemini models), or a Grok subscription." },
  supports: { veto: "hard", steer: true, effort: true, cost: false, rateLimits: false, resume: false, background: false, mcp: false },
  notes: [
    "Signed in with Cursor, it runs on your Cursor plan's usage: a fallback when another connection hits its limit",
    "Grok Build reports tokens, not dollars: runs on a plan count as free",
    "It can't add Radar's notes to a typed prompt: they arrive with its next tool call, or as its turn ends",
  ],
  efforts: GROK_EFFORTS,
  // Grok Build 2.0.9: "Not signed in. To authenticate without a browser, run: grok login --device-code".
  down: { login: /not signed in/i },
  env: GROK_ENV,
  available: () => onPath("grok"),
  create: (cfg) => new GrokHarness(cfg),
  discover(o) {
    if (!onPath("grok"))
      return {
        status: { name: NAME, installed: false, ready: false, detail: `not installed: ${this.install}`, connections: [] },
        offers: [],
      };
    const r = run("grok", ["models"], { timeoutMs: 30_000, input: "" });
    const { login, models } = parseGrokModels(`${r.stdout}\n${r.stderr}`);
    const v = run("grok", ["--version"], { timeoutMs: 10_000, input: "" }).stdout.trim().split(/\s+/)[1];
    const id = connectionOf(login);
    const ids = [...new Set([...models, ...(o.extraModels[`${NAME}/${id}`] ?? [])])];
    const offers: Offer[] = ids.map((m) => ({
      route: `${NAME}/${id}/${m}`,
      harness: NAME,
      connectionKey: `${NAME}/${id}`,
      connection: id,
      provider: null,
      model: m,
      context: null,
      maxOut: null,
      thinking: true,
      images: true,
      efforts: GROK_EFFORTS,
      cost: null,
      custom: false,
    }));
    const ready = !!login && r.ok;
    const connection: ConnectionStatus = {
      key: `${NAME}/${id}`,
      harness: NAME,
      id,
      name: id === "cursor" ? "Cursor plan" : "Grok subscription",
      auth: "subscription",
      ready,
      custom: false,
      models: ids.length,
      why: ready ? null : "not signed in: run grok login --device-auth",
    };
    return {
      status: {
        name: NAME,
        installed: true,
        ready,
        version: v,
        connections: [connection],
        detail: ready ? `signed in with ${login}` : "installed; not signed in",
      },
      offers,
    };
  },
  modelInfo: () => ({ custom: false, efforts: GROK_EFFORTS, cost: null, context: null }),
  modelArg: (r) => r.model,
  // Cursor lists dozens of models across providers: you pick the ones to use (radar models add grok/cursor <model>).
  pickByDefault: () => true,
  connectionEnv: () => ({}),
  // Its sign-in lives on the machine that runs it.
  hubSecret: () => null,
  legacyRoute: (model) => ({ harness: NAME, connection: model ? "cursor" : null, model: model || null, effort: null }),
  dataUse: (r) =>
    r.connection === "cursor"
      ? {
          trains: "setting",
          why: "your Cursor plan's Privacy Mode decides (on by default for Teams; off on individual plans unless you turn it on)",
          check: "https://cursor.com/settings",
        }
      : { trains: "setting", why: "your Grok account's data setting decides", check: "https://grok.com/settings" },
  // Its input box, read the kit's way (a `>`-style prompt line, Enter to send): not yet checked against a live Grok
  // Build screen.
  tui: promptBox(),
  hook: claudeHooks({ aliases: GROK_TOOLS, inputKeys: KEYS, prompt: null }),
  // No sessionLog: Grok Build 2.x keeps each conversation in a content-addressed store
  // ($GROK_HOME/agent-host/sessions/<id>/session.sqlite) that Radar can't read line by line, so a Grok Build lead
  // neither resumes nor notices a limit mid-conversation. What was typed into it is a plain file, though: the lead
  // carries those lines back to the configuration it returns to (src/lead/sessions.ts).
  typedLog: grokTyped,
};
