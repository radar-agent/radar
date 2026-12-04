// The harness kit: the parts most adapters share, so a new harness (src/harness/<name>/) is mostly a description of
// itself, not code (src/harness/README.md says how to add one). What every harness gets from here:
//   - The stream's reduction (StreamFold): a run's answer, usage, model and session, and whether it failed, from its
//     event stream, the same way for a worker's tab and a one-shot run (headlessFromStream). The last turn decides: a
//     failure the harness reports stands until a later turn completes.
//   - Environments: the hook's (hookEnv: how its hooks reach radar, for which role and ticket), a run's (runEnv: the
//     allowlist, its login's variables, then those), and a connection's (connectionKeyEnv: the vault's key on an API
//     connection, your shell's withheld on a subscription).
//   - Effort: a level the harness doesn't take reaches it as the nearest it does (effortArg).
// Claude Code's ways are Radar's lingua franca, because the agent CLIs copy them:
//   - Tool names. Radar's policy and the worker tab's transcript read Claude Code's names (Bash, Read, Edit…). A
//     harness with its own names lists each one's Claude Code equivalent once (`ToolAliases`), and from that comes
//     everything else: which of its tools a role gets (`harnessTools`), and its hook calls read back in Radar's terms.
//   - Hooks. Claude Code's hook format (PreToolUse/PostToolUse/UserPromptSubmit/Stop, JSON in on stdin, a
//     `hookSpecificOutput` or `decision: block` reply out) is followed by Codex and Grok Build. `claudeHooks()` speaks
//     it, with the few ways they differ as options.
//   - Headless runs. A harness that streams events for a worker's tab gets its one-shot runs from the same parser
//     (`headlessFromStream`): one parser, not two.
//   - Session logs. Claude Code and pi write a conversation as lines of `{type, message: {role, content}}`
//     (chatMessage reads them for the lead's fallback; chatParts, with tool calls, for the web UI's Radar panel).
//   - The input box. The agent TUIs draw a prompt line (`> `, `❯ `, `› `, sometimes inside a box's `│`) above their
//     footer, submitted with Enter (promptBox: what's typed in it, for typing into the lead's tab).

import type { Db } from "../data/db.ts";
import { type AgentEnvSpec, agentEnv } from "../lib/agent-env.ts";
import { type EffortLevel, nearestEffort } from "../lib/effort.ts";
import type { Home } from "../lib/home.ts";
import { run } from "../lib/run.ts";
import { RADAR_CMD } from "../lib/self.ts";
import { readSecret } from "../secrets/vault.ts";
import {
  type HookIO,
  type KeyedConnection,
  NO_USAGE,
  type RunResult,
  type SessionMessage,
  type SessionPart,
  type StreamCommand,
  type StreamEvent,
  type Tool,
  type TuiSpec,
  type Usage,
} from "./harness.ts";

/** What an agent's hooks need to reach radar: the command that runs it, and the role and ticket they speak for. Every
 *  start sets it (a tab, a headless run, the lead), whatever the harness: a command hook reads RADAR_ROLE and
 *  RADAR_TICKET, pi's extension also RADAR_HOOK_CMD. */
export const hookEnv = (role: string, ticket?: string | null): Record<string, string> => ({
  RADAR_HOOK_CMD: RADAR_CMD,
  RADAR_ROLE: role,
  ...(ticket ? { RADAR_TICKET: ticket } : {}),
});

/** A run's environment: the allowlist and its harness's login variables (`spec`, src/lib/agent-env.ts), what the
 *  caller gave (`env`: Radar's home, PATH, the connection's key), then the hook's. */
export const runEnv = (
  spec: AgentEnvSpec,
  r: { env?: Record<string, string>; role: string; ticket?: string | null },
  pass?: string[],
): Record<string, string> => agentEnv(spec, { ...r.env, ...hookEnv(r.role, r.ticket) }, { pass });

/** The effort a harness is given for a level Radar names: the level itself when the harness takes it, else the nearest
 *  below, else its lowest (Grok Build's high for xhigh and max; Claude Code's and Codex's low for off and minimal). */
export const effortArg = (levels: readonly EffortLevel[], e: EffortLevel | null | undefined): EffortLevel | null =>
  e ? nearestEffort(levels, e) : null;

/** What a connection's key needs in the agent's environment: each variable it travels in set to `key`, and each one your
 *  shell may export that the harness would read instead set empty. No key (a subscription): only the withholding. */
export function connectionKeyEnv(conn: KeyedConnection, key: string | null = null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const v of conn.withhold ?? []) out[v] = "";
  if (key) for (const v of conn.keyVars ?? []) out[v] = key;
  return out;
}

/** A connection's environment from its declaration: on an API key, the key from Radar's vault (refused when it isn't
 *  there, rather than starting on your shell's); on a subscription, keys your shell exports withheld. A connection the
 *  harness doesn't declare needs nothing. */
export function vaultConnectionEnv(
  c: { db: Db; home: Home },
  harness: string,
  conns: KeyedConnection[],
  id: string | null,
): Record<string, string> {
  const conn = id ? conns.find((x) => x.id === id) : undefined;
  if (!conn) return {};
  if (conn.auth !== "api-key" || !conn.secret) return connectionKeyEnv(conn);
  const k = readSecret(c, conn.secret).value;
  if (!k) throw new Error(`${harness}/${conn.id} needs ${conn.secret} in Radar's vault (radar secret set ${conn.secret})`);
  return connectionKeyEnv(conn, k);
}

/** The vault secret a declared connection's key comes from (the hub's to give a worker machine), or null. */
export const hubSecretOf = (conns: KeyedConnection[], id: string): string | null => conns.find((x) => x.id === id)?.secret ?? null;

/** Claude Code's tool names (lowercased) as Radar's tools: what the policy judges a call as. Anything else is "other". */
export const RADAR_TOOL: Record<string, Tool> = {
  read: "read",
  ls: "read",
  write: "write",
  edit: "edit",
  multiedit: "edit",
  bash: "bash",
  grep: "grep",
  glob: "find",
  find: "find",
  webfetch: "web",
  websearch: "web",
  notebookedit: "edit",
};

/** A harness's tool names, each mapped to the Claude Code tool it is (Grok Build: run_terminal_command → Bash). A name
 *  not listed is taken as it is. */
export type ToolAliases = Record<string, string>;

/** The Claude Code name for one of a harness's tools. */
export const claudeName = (aliases: ToolAliases | undefined, name: string) => aliases?.[name] ?? name;

/** The harness's own names for a role's tools, from a table of Radar's tools to its own (a harness without one maps it
 *  to nothing). The list is always explicit: a role with none gets none, never the harness's defaults. */
export const mappedTools = (map: Record<Tool, string[]>, tools: Tool[]): string[] => [...new Set(tools.flatMap((t) => map[t]))];

/** The harness's own names for a role's tools: each of its tools whose Claude Code equivalent is one of them. */
export function harnessTools(aliases: ToolAliases, tools: Tool[]): string[] {
  return Object.keys(aliases).filter((n) => {
    const t = RADAR_TOOL[claudeName(aliases, n).toLowerCase()];
    return t !== undefined && tools.includes(t);
  });
}

/** A tool's input with the harness's keys renamed to Claude Code's (Grok Build's read_file names its file in
 *  `target_file`; Radar's policy and transcript read `file_path`). */
export function renameKeys(input: Record<string, unknown>, keys: Record<string, string> | undefined): Record<string, unknown> {
  if (!keys) return input;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) out[keys[k] ?? k] = v;
  return out;
}

const denyJson = (reason: string) =>
  JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });

/** The hook replies Claude Code defined, which Codex and Grok Build also read. Options are the ways they differ:
 *  - aliases, inputKeys: its tool names and input keys, as Claude Code's (above);
 *  - prompt: how a UserPromptSubmit hook adds to the prompt: its stdout as is (Claude Code), a `hookSpecificOutput`
 *    (Codex), or not at all (Grok Build discards an allowing hook's output): then what Radar would have added waits
 *    for the agent's next tool call or the end of its turn (src/hook/hook.ts);
 *  - split: a call that is really several (a Codex patch touching several files), as Radar's calls;
 *  - toolEnds: false for a harness whose post-tool hook misses calls (default true: see HookIO.toolEnds). */
export function claudeHooks(o: {
  aliases?: ToolAliases;
  inputKeys?: Record<string, string>;
  prompt: "stdout" | "context" | null;
  split?: (name: string, input: Record<string, unknown>) => { name: string; input: Record<string, unknown> }[] | null;
  toolEnds?: boolean;
}): HookIO {
  return {
    calls(p) {
      // Claude Code and Codex send tool_name/tool_input; Grok Build sends toolName/toolInput.
      const name = String(p.tool_name ?? p.toolName ?? "?");
      const input = renameKeys((p.tool_input ?? p.toolInput ?? {}) as Record<string, unknown>, o.inputKeys);
      return o.split?.(name, input) ?? [{ name: claudeName(o.aliases, name), input }];
    },
    deny: denyJson,
    allow: () => "",
    // Answered under the event that fired: PostToolUse, or Claude Code's PostToolUseFailure after a call that failed.
    postTool: (m, p) =>
      m ? JSON.stringify({ hookSpecificOutput: { hookEventName: String(p?.hook_event_name ?? "PostToolUse"), additionalContext: m } }) : "",
    toolEnds: o.toolEnds ?? true,
    prompt:
      o.prompt === "stdout"
        ? (add) => add
        : o.prompt === "context"
          ? (add) => (add ? JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: add } }) : "")
          : null,
    // A Stop hook's block keeps the turn going, with the reason as what to do next.
    stop: (news) => (news ? JSON.stringify({ decision: "block", reason: news }) : ""),
    steerOn: "post-tool",
  };
}

/** What a run's event stream comes to, one parsed line at a time: its answer (the latest `final`), usage (the latest
 *  totals), model and session, and whether it failed. The last turn decides: an `error` stands until a later event
 *  clears it with "" (a turn that completed after a retry: Codex's "Reconnecting... 1/5", pi's own retries), so a run
 *  that recovered isn't a failure, and one that failed after its last completed turn is. A worker's tab and a headless
 *  run read a stream through this, so the two never disagree. */
export class StreamFold {
  text = "";
  usage: Usage = { ...NO_USAGE };
  error: string | null = null;
  model: string | null;
  session: string | null = null;
  constructor(model: string | null = null) {
    this.model = model;
  }
  /** Takes one event (a parser's answer for a line) and hands it back. */
  add(ev: StreamEvent | null): StreamEvent | null {
    if (!ev) return ev;
    if (ev.final !== undefined) this.text = ev.final;
    if (ev.usage) this.usage = ev.usage;
    if ("error" in ev) this.error = ev.error ? ev.error : null;
    if (ev.session) this.session = ev.session;
    if (ev.model) this.model = ev.model;
    return ev;
  }
}

/** Every line of a stream's output, read with its parser. */
export function foldStream(out: string, parse: StreamCommand["parse"], model: string | null = null): StreamFold {
  const f = new StreamFold(model);
  for (const line of out.split("\n")) if (line.trim()) f.add(parse(line));
  return f;
}

/** A one-shot run from a harness's stream: runs its command to the end and reads every line with its own parser, so
 *  a harness writes one parser for both a worker's tab and a headless run. A run that exits non-zero without saying
 *  why in its stream fails with the end of its stderr (less its `quiet` lines), else of its stdout. */
export function headlessFromStream(
  stream: StreamCommand,
  o: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number; model: string | null },
): RunResult {
  const [bin, ...args] = stream.argv as [string, ...string[]];
  const r = run(bin, args, { cwd: o.cwd, env: o.env, timeoutMs: o.timeoutMs ?? 10 * 60_000, input: stream.input ?? "" });
  const f = foldStream(r.stdout, stream.parse, o.model);
  const stderr = stream.quiet
    ? r.stderr
        .split("\n")
        .filter((l) => !stream.quiet?.test(l))
        .join("\n")
    : r.stderr;
  const error = f.error ?? (!r.ok ? (stderr.trim() || r.stdout.trim()).slice(-2000) || `${bin} exited ${r.status}` : null);
  return {
    ok: r.ok && !error,
    text: f.text,
    usage: f.usage,
    model: f.model,
    ms: r.ms,
    ...(f.session ? { session: f.session } : {}),
    ...(error ? { error } : {}),
  };
}

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .map((c) =>
            c && typeof c === "object" && (c as { type?: string }).type === "text" ? String((c as { text?: string }).text ?? "") : "",
          )
          .join("")
      : "";

/** A message in a session log written as Claude Code and pi write theirs: `{type, message: {role, content}}`. A failed
 *  model call is Claude Code's isApiErrorMessage or pi's stopReason "error" (its words in errorMessage). */
export function chatMessage(l: Record<string, unknown>): SessionMessage | null {
  const m = (l.message ?? null) as { role?: string; content?: unknown; stopReason?: string; errorMessage?: string } | null;
  if (!m || typeof m !== "object") return null;
  const role = String(m.role ?? l.type ?? "");
  if (role !== "user" && role !== "assistant") return null;
  const failed = l.isApiErrorMessage === true || m.stopReason === "error";
  return { role, text: failed && m.errorMessage ? m.errorMessage : textOf(m.content), failed };
}

/** A tool result's content as text: a string, or blocks of text (images and the like are left out). */
const flatText = (v: unknown): string =>
  typeof v === "string"
    ? v
    : Array.isArray(v)
      ? v
          .map((b) =>
            typeof b === "string"
              ? b
              : b && typeof b === "object" && typeof (b as { text?: unknown }).text === "string"
                ? (b as { text: string }).text
                : "",
          )
          .filter(Boolean)
          .join("\n")
      : "";

type ChatBlock = {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
  arguments?: unknown;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
};
const objectOf = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** Everything a line of a Claude Code or pi session log carries, for showing the conversation. Claude Code: text,
 *  `tool_use` and (in the next user line) `tool_result` blocks; its own notes (`isMeta`) and subagents' lines
 *  (`isSidechain`) aren't the conversation. pi: text and `toolCall` blocks, and a `toolResult` message per result. */
export function chatParts(l: Record<string, unknown>): SessionPart[] {
  if (l.type === "system" && l.subtype === "compact_boundary") return [{ kind: "compacted" }];
  if (l.isMeta === true || l.isSidechain === true) return [];
  const m = (l.message ?? null) as {
    role?: string;
    content?: unknown;
    stopReason?: string;
    errorMessage?: string;
    toolCallId?: string;
    isError?: boolean;
  } | null;
  if (!m || typeof m !== "object") return [];
  const role = String(m.role ?? l.type ?? "");
  if (role === "toolResult")
    return [{ kind: "result", id: String(m.toolCallId ?? ""), text: flatText(m.content), error: m.isError === true }];
  if (role !== "user" && role !== "assistant") return [];
  if (l.isApiErrorMessage === true || m.stopReason === "error")
    return [{ kind: "text", role: "assistant", text: m.errorMessage || textOf(m.content), failed: true }];
  if (typeof m.content === "string") return m.content.trim() ? [{ kind: "text", role, text: m.content }] : [];
  const out: SessionPart[] = [];
  for (const b of (Array.isArray(m.content) ? m.content : []) as ChatBlock[]) {
    if (!b || typeof b !== "object") continue;
    if (b.type === "text" && typeof b.text === "string" && b.text.trim()) out.push({ kind: "text", role, text: b.text });
    else if ((b.type === "tool_use" || b.type === "toolCall") && b.id)
      out.push({ kind: "call", id: b.id, name: String(b.name ?? "?"), input: objectOf(b.input ?? b.arguments) });
    else if (b.type === "tool_result" && b.tool_use_id)
      out.push({ kind: "result", id: b.tool_use_id, text: flatText(b.content), error: b.is_error === true });
  }
  return out;
}

/** The input box as the agent TUIs draw it: the lowest prompt line on the screen (`> `, `❯ `, `› `, inside a box's
 *  `│` or not), read bottom up so the person's earlier messages, which Claude Code shows with the same `> ` above it,
 *  never read as a draft. A placeholder (`Try "…"`) is an empty box; a selection menu (`❯ 1. Yes`) reads as text, so
 *  nothing is typed into a question. Submitted with Enter. */
export function promptBox(o: { submit?: string; placeholder?: RegExp; lines?: number } = {}): TuiSpec {
  const placeholder = o.placeholder ?? /^Try "/;
  return {
    submit: o.submit ?? "enter",
    input(screen) {
      const lines = screen
        .replace(/\s+$/, "")
        .split("\n")
        .slice(-(o.lines ?? 15))
        .reverse();
      for (const l of lines) {
        const m = /^[\s│┃|]*[>❯›](?:\s+(.*?))?[\s│┃|]*$/.exec(l);
        if (!m) continue;
        const text = (m[1] ?? "").trim();
        return placeholder.test(text) ? "" : text;
      }
      return null;
    },
  };
}
