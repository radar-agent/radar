// The harness abstraction: what Radar needs from an agent runtime. Every agent Radar runs goes through this interface.
// How to add a harness: src/harness/README.md.
//
// What's shared, regardless of harness:
//   - the context: Radar compiles the system prompt and first message itself (src/context/compile.ts);
//   - the guardrails: every tool call goes through `radar hook pre-tool`, which normalizes the call and asks one policy
//     function (src/policy/policy.ts); no harness holds rules of its own;
//   - the tools: roles name abstract tools and each harness maps them (a harness without one maps it to nothing);
//   - usage: token counts and cost land in the `usage` table;
//   - the parts in src/harness/kit.ts.
import { spawnSync } from "node:child_process";
import type { Db } from "../data/db.ts";
import type { AgentEnvSpec } from "../lib/agent-env.ts";
import type { Config, HarnessName, Tier } from "../lib/config.ts";
import type { EffortLevel } from "../lib/effort.ts";
import type { Home } from "../lib/home.ts";
import type { Cats } from "../usage/categories.ts";
import type { DataUse } from "./data-use.ts";
import type { McpServerSpec } from "./mcp.ts";
import type { HarnessStatus, Offer } from "./offers.ts";
import type { Route } from "./routes.ts";
import type { TelemetryRecord } from "./telemetry.ts";

/** Tools a role may name; each harness maps them to its own. */
export const TOOLS = ["read", "write", "edit", "bash", "grep", "find", "web", "artifacts"] as const;
export type Tool = (typeof TOOLS)[number];

export type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number; costUsd: number };
export const NO_USAGE: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };

/** One model request of a run, for the usage ledger (src/usage/ledger.ts): numbers only, no text. */
export type LedgerRequest = {
  /** Order within the run, by when it started (subagents' requests interleaved with the main thread's). */
  seq: number;
  /** For a subagent's request, the tool call that started the subagent. */
  parentTool: string | null;
  at: number;
  /** From the request's start to its last block. */
  ms: number | null;
  /** From the request's start to its first block written (the harness records blocks, not tokens). */
  ttftMs: number | null;
  model: string | null;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  /** Its window (input + cache read + cache write), when that isn't its token sum: a turn of several requests (grain
   *  `turn`) reports its requests' sum, so its window is their average. Absent: the sum. */
  context?: number;
  /** How many tool calls it asked for. */
  tools: number;
  /** The harness compacted the conversation just before it. */
  compacted: boolean;
  /** What its window held by category, estimated from the transcript (src/usage/categories.ts: characters / 4, raw,
   *  before scaling to the window and before Radar's sections are told apart). Absent: the harness can't say. */
  est?: Cats | null;
  /** What its output was made of: reasoning (exact when the provider reports thinking tokens), answers and tool-call
   *  arguments (estimated), for splitting `output`. */
  gen?: { reasoning: number; reasoningExact: boolean; answers: number; calls: number } | null;
  /** Its last block is in the transcript and its tool calls have their results: a session still going (Radar's own)
   *  folds only settled requests. Absent: settled. */
  settled?: boolean;
  /** The provider's request id, when the harness reports one: joins a transcript's request to the same request in
   *  its telemetry (src/harness/telemetry.ts: mergeTelemetry). Not recorded. */
  id?: string | null;
  /** What made it when it wasn't the agent's own turn, in the harness's words: a tool's own model call, a compaction,
   *  a cache refresh. Absent or null: the agent's own. */
  via?: string | null;
};
/** One tool call of a run. Tokens are estimated (characters / 4). */
export type LedgerTool = {
  requestSeq: number | null;
  parentTool: string | null;
  tool: string;
  /** For a shell call, the first program it runs. */
  program: string | null;
  at: number;
  ms: number | null;
  ok: boolean | null;
  argTokens: number;
  resultTokens: number;
  /** The skill it loaded, when it read a skill's file (a path under a skills folder) or called a skill tool. */
  skill?: string | null;
};
/** A session's requests and tool calls. `harness`: the harness that read it (every ledger row names one). `grain`: what one
 *  request row is: one model request (a transcript; the default), or one turn of several (a harness whose own report is
 *  per turn, Grok Build's usage.json). */
export type Ledger = { session: string; harness?: string; grain?: "request" | "turn"; requests: LedgerRequest[]; tools: LedgerTool[] };
/** Reading a session that may still be going (Radar's own): a transcript untouched for `idleMs` is finished, so its last
 *  request is settled too. `env`: where the harness keeps its files (its config folder). */
export type LedgerOpts = { idleMs?: number; now?: number; env?: NodeJS.ProcessEnv };

export type RunSpec = {
  /** Role name, for the policy engine and the usage ledger. */
  role: string;
  /** How hard the model thinks (src/tasks/risk.ts); the harness's own default when absent. */
  effort?: EffortLevel | null;
  system: string;
  prompt: string;
  cwd: string;
  tools: Tool[];
  tier: Tier;
  /** The connection, from the route that picked this harness (claude: subscription|api; codex: subscription|api|
   *  openrouter); null or absent for the harness's default. */
  connection?: string | null;
  /** The model, from the route that picked this harness (src/harness/routes.ts); null for the harness's own default.
   *  Absent: the `models` setting for the tier. */
  model?: string | null;
  ticket?: string | null;
  timeoutMs?: number;
  /** Extra environment for the agent and its hooks. */
  env?: Record<string, string>;
  /** MCP servers from connected services, by name, harness-neutral (src/harness/mcp.ts); none unless a service grants
   *  the role. The adapter turns them into its own config. */
  mcp?: Record<string, McpServerSpec>;
  /** A one-shot run's answer is a JSON value of this shape (a JSON Schema): a harness that `supports.reply` holds the
   *  model to it and hands the value back as `RunResult.reply`; one that doesn't is told it in the prompt
   *  (src/harness/reply.ts). Either way core checks the value against the schema. */
  reply?: Record<string, unknown>;
};

/** `reply`: the value a harness held to `RunSpec.reply` gave back, unchecked; absent when it gave none. */
export type RunResult = {
  ok: boolean;
  text: string;
  usage: Usage;
  model: string | null;
  ms: number;
  error?: string;
  session?: string;
  reply?: unknown;
};

export type InteractiveSpec = Omit<RunSpec, "timeoutMs"> & {
  /** Where to write the system prompt and settings files the command refers to. */
  scratchDir: string;
  /** What the worker's tab is called in its title (the ticket id and title). */
  label?: string;
  /** A conversation to start under a chosen id, or to resume (with the current system prompt, settings and hooks). A
   * harness that can't resume starts fresh. */
  session?: { id: string; resume: boolean };
};

/** A connection whose key is Radar's to give or to withhold (src/harness/kit.ts: connectionKeyEnv). On a subscription
 *  the harness's own login pays, and any key the shell exports that it would use instead is withheld; on an API key
 *  the key comes from Radar's vault. */
export type KeyedConnection = {
  id: string;
  auth: "subscription" | "api-key";
  /** The vault secret its key comes from (api-key). */
  secret?: string;
  /** The variables the key travels in (claude/api: ANTHROPIC_API_KEY; codex/api: CODEX_API_KEY and RADAR_CODEX_KEY). */
  keyVars?: string[];
  /** Variables the shell may export that the harness would read instead: always set empty. */
  withhold?: string[];
};

/** A message in a session's log, as Radar reads it: who said it, the text, and whether it's the harness reporting a
 *  failed model call (a usage limit, a lost login, an outage), in which case `text` is its words. */
export type SessionMessage = { role: "user" | "assistant"; text: string; failed: boolean };

/** One piece of a session line, for showing the conversation (the web UI's Radar panel, src/lead/chat.ts): something
 *  one side said (`failed`: the harness reporting a failed model call, in its words), a tool call, a tool call's
 *  result (paired by id), or the conversation compacting. */
export type SessionPart =
  | { kind: "text"; role: "user" | "assistant"; text: string; failed?: boolean }
  | { kind: "call"; id: string; name: string; input: Record<string, unknown> }
  | { kind: "result"; id: string; text: string; error: boolean }
  | { kind: "compacted" };

/** Where an attended session's conversation is written and how to read it: the lead resumes from it (with
 *  supports.resume) and switches configurations when a failed call in it says the agent is down (src/lead/fallback.ts). */
export type SessionLog = {
  /** The log's file, or null while there's none. `id`: the id Radar started the session under (InteractiveSpec.session)
   *  for a harness that takes one; `since`: when it started, for one that names its own (Codex): its log is the first
   *  begun in `cwd` after that. */
  file(cwd: string, o: { id: string; since?: number; env?: NodeJS.ProcessEnv }): string | null;
  /** The message one line (a parsed JSON object) carries, or null for a line that isn't one. */
  message(line: Record<string, unknown>): SessionMessage | null;
  /** Everything one line carries for showing the conversation: what was said, tool calls and their results. None: the
   *  web UI's Radar panel shows only the messages it sent itself, and says why. */
  parts?(line: Record<string, unknown>): SessionPart[];
};

/** How an interactive session's screen reads to Radar typing into the lead's tab (src/lead/deliver.ts): the key that
 *  sends what's in its input box, and what's typed there now. */
export type TuiSpec = {
  /** The key that sends what's in its input box, in Herdr's key names (`enter`). */
  submit: string;
  /** What's typed in its input box, read from its screen: "" when it's empty (a placeholder is empty), null when no
   *  input box shows. A selection menu reads as text in it, so nothing is typed into a question. */
  input(screen: string): string | null;
};

/** A line typed into an interactive session (the person's or Radar's), read back from the harness's own record. */
export type TypedLine = { at: number; text: string };

/** How a harness words the agent being down, beyond what Radar knows from the providers themselves (a 429, "quota",
 *  "invalid api key": src/harness/down.ts). Read by isAgentDown and resetTime for every harness's messages. */
export type DownWords = {
  /** What it says at a usage limit ("You've hit your 5-hour limit"). */
  limit?: RegExp;
  /** What it says when its login is gone ("Please run /login", "Not signed in"). */
  login?: RegExp;
  /** What, in a usage-limit message, says the limit is the model's own and the connection's other models still work
   *  ("Switch to Auto"): the hold is then on that model alone. */
  model?: RegExp;
  /** How it says when a limit resets, on the wall clock, with named groups: h, ap (am|pm), and optionally m (minutes),
   *  mon (Jan…Dec), day, year and tz (an IANA zone; without one, the machine's). */
  resets?: RegExp[];
};

/** What a harness can do, declared by its adapter. Radar decides by these, never by a harness's name:
 *  - veto: whether Radar's policy can stop a tool call before it runs. "hard": a hook the harness obeys; "advisory":
 *    the agent asks only when it chooses to (ACP's permission requests); "none". A harness without a hard veto shows a
 *    warning wherever it's chosen for a role that changes files or runs commands.
 *  - steer: a message reaches a running agent between steps (radar tell).
 *  - effort: it takes an effort level.
 *  - cost: it reports what a run cost in dollars (otherwise tokens only, priced from the catalog when known).
 *  - rateLimits: it reports how close a connection is to its limits before hitting them.
 *  - resume: an attended session (the lead) can pick its conversation back up from its session log (sessionLog, which
 *    must be declared, and must take Radar's session id).
 *  - background: the agent keeps commands running in the background (`radar events --wait`, when asked for).
 *  - mcp: it takes the MCP servers of connected services (RunSpec.mcp); without it, the role runs without them, and
 *    its switch says so (registry: harnessNotes).
 *  - reply: a one-shot run can be held to a JSON Schema (RunSpec.reply) and hand back the value (RunResult.reply);
 *    without it, the shape is asked for in the prompt and read from the reply's text. */
/** What a run can do beyond Radar's own tools, which a skill may need (a plugin's `metadata.radar.harness`). */
export const ABILITIES = ["artifacts", "mcp", "subagents", "web", "images"] as const;
export type Ability = (typeof ABILITIES)[number];

export type Supports = {
  veto: "hard" | "advisory" | "none";
  steer: boolean;
  effort: boolean;
  cost: boolean;
  rateLimits: boolean;
  resume: boolean;
  background: boolean;
  mcp: boolean;
  reply: boolean;
  /** The abilities its runs have (`mcp` is the field above): true, or "interactive" when only its own terminal UI has
   *  it (workerMode interactive, the lead's tab). One it lacks is left out. */
  abilities: Partial<Record<Exclude<Ability, "mcp">, true | "interactive">>;
};

/** What Radar knows about a configuration's model without running anything. */
export type ModelInfo = {
  custom: boolean;
  efforts: EffortLevel[] | null;
  cost: { input: number; output: number } | null;
  context: number | null;
};

/** How a harness's hook talks: Radar's one `radar hook <event> --harness <name>` entry point reads the harness's payload
 *  and answers in its format through these. */
export type HookIO = {
  /** The tool calls a pre-tool payload asks for, in Radar's names (one, or several for a patch that touches several
   *  files). `name` is the harness's tool name; `input` uses file_path/command where the call has them. */
  calls(payload: Record<string, unknown>): { name: string; input: Record<string, unknown> }[];
  deny(reason: string): string;
  /** An allowed call; `steer` is a message for the worker when this harness takes it on the pre-tool reply (pi). */
  allow(steer: string | null): string;
  /** After a tool call: a message for the worker, if one is waiting. `payload` is the hook's own (which event fired). */
  postTool(message: string | null, payload?: Record<string, unknown>): string;
  /** Whether post-tool runs after every call pre-tool let through, failed ones included (Claude Code's PostToolUse and
   *  PostToolUseFailure, pi's tool_result). The silence watchdog then knows a call in flight (a long build) from an
   *  agent gone quiet (src/conductor/silence.ts); false: it watches for silence alone, and a long silent call is
   *  stopped at workerIdleMinutes. */
  toolEnds: boolean;
  /** On a typed prompt: what to add to it. Null: the harness can't add to a prompt (Grok Build), so what would have been
   *  added waits for the agent's next tool call or the end of its turn. */
  prompt: ((add: string) => string) | null;
  /** When the agent is about to sit idle (the end of its turn; pi's extension also asks while idle): news for the lead,
   *  or "" for none. Answered so the agent carries on with it (Claude Code, Codex: the Stop hook's block; pi: text its
   *  extension sends in). */
  stop(news: string): string;
  /** Where mid-run messages ride: the pre-tool reply (pi) or the post-tool hook (Claude Code, Codex). */
  steerOn: "pre-tool" | "post-tool" | null;
};

/** One harness: everything Radar needs to know about an agent runtime, in one place (src/harness/registry.ts lists
 *  them). Adding a harness is writing one of these, mostly from the parts in src/harness/kit.ts. */
export type HarnessAdapter = {
  /** The name configurations use: claude, pi, codex. */
  name: string;
  /** What people call it: Claude Code, pi, Codex. */
  label: string;
  /** How to install it, for a harness that isn't. */
  install: string;
  supports: Supports;
  /** What the docs site says about it (scripts/docs/generate.ts). support: "Tested in CI" only when the real-model CI
   *  job has passed for it for a month (docs/plans/docs.md). */
  docs: { support: "Tested in CI" | "Maintained" | "Community"; blurb: string };
  /** Caveats worth showing beside its switch. */
  notes: string[];
  /** What an agent that changes files on this harness is told about it: a limit of the harness's own that Radar's
   *  rules can't lift, with the way around it. */
  workerNote?: string;
  /** The effort levels it understands (a model may have fewer). Any other reaches it as the nearest below (effortArg). */
  efforts: EffortLevel[];
  /** Its words for a usage limit, a lost login and a limit's reset (src/harness/down.ts). */
  down?: DownWords;
  /** Its connections whose key Radar gives or withholds (connectionEnv and hubSecret follow from these). */
  connections?: KeyedConnection[];
  /** The environment its own login needs (src/lib/agent-env.ts). */
  env: AgentEnvSpec;
  available(): boolean;
  create(cfg: Config): Harness;
  /** Its connections and models, read from the harness itself. `secrets`: names in Radar's vault (never values). */
  discover(o: { secrets: Set<string>; extraModels: Record<string, string[]> }): { status: HarnessStatus; offers: Offer[] };
  modelInfo(r: Route): ModelInfo;
  /** What `--model` gets for a configuration (pi takes provider/model). */
  modelArg(r: Route): string | null;
  /** Whether a connection lists so many models that the person picks the ones to use (hosted catalogs). */
  pickByDefault(connection: string, custom: boolean): boolean;
  /** The environment a connection needs (a key from Radar's vault; a key the shell exports, withheld). */
  connectionEnv(c: { db: Db; home: Home }, r: Route): Record<string, string>;
  /** The vault secret a connection's key comes from, when it's the hub's to give (claude/api: ANTHROPIC_API_KEY); null
   *  when the machine that runs it must be set up itself (a subscription login, pi's own keys, a server it runs). A
   *  worker machine runs a connection the hub supplies without having it set up (src/machines/machines.ts). */
  hubSecret(connection: string): string | null;
  /** The configuration the single-harness `harness` setting means, for a tier's model (empty: the harness's default). */
  legacyRoute(model: string | null): Route;
  /** Whether the provider may train on what a configuration sends it (src/harness/data-use.ts). `custom`: its
   *  connection is a server the person runs. Must be cheap: files and caches only. */
  dataUse(r: Route, o: { custom: boolean }): DataUse;
  /** Where an attended session's conversation is written and how to read its lines: resuming the lead, and switching it
   *  when its connection stops mid-conversation (src/lead/fallback.ts). None: the lead neither resumes nor switches. */
  sessionLog?: SessionLog;
  /** What was typed into its interactive sessions started in `cwd` since `since` (the person's lines and Radar's), oldest
   *  first, for a harness whose conversation Radar can't read (no sessionLog): what the lead carries back when it
   *  leaves this harness. None (and no sessionLog): the next session starts with no carry-over. */
  typedLog?(cwd: string, o: { since: number; env?: NodeJS.ProcessEnv }): TypedLine[];
  /** How its interactive screen reads: the submit key and its input box (src/lead/deliver.ts types the lead's first
   *  message, the conductor's wakes and the web UI's messages through it). */
  tui: TuiSpec;
  /** The smallest request a connection can make (its cheapest model, a one-word answer, no tools): while it's held for
   *  a usage limit, the conductor sends this every few minutes, and lifts the hold when it goes through
   *  (src/conductor/limit-check.ts). With `model`, the request runs on that model (a hold on that model alone), or
   *  null when it can't. None: the hold waits for its reset, with an hourly probe. */
  limitCheck?(connection: string, model?: string): { argv: string[]; input?: string } | null;
  /** Where it compacts a conversation on its own, in tokens, for a model whose window is `window`, when it can say (a
   *  setting it reads, a documented threshold); null when it can't. Insights draws the headroom past it. None: Insights
   *  falls back to where the ledger saw it compact. */
  autoCompact?(window: number, env?: NodeJS.ProcessEnv): number | null;
  /** How its runs' usage reaches the ledger (src/harness/telemetry.ts). */
  telemetry: TelemetrySpec;
  hook: HookIO;
};

/** One OpenTelemetry log event as `radar telemetry-sink` hands it to an adapter: its name, when it was sent, and its
 *  attributes with the resource's (OTLP's typed values as plain ones; a number may arrive as a string). */
export type OtlpEvent = { name: string; at: number; attrs: Record<string, string | number | boolean | null> };

/** How a harness's usage reaches the ledger, and how much of it does. The docs' harness page and the usage-complete
 *  invariant read the facts; `otlp` is how its telemetry is captured. */
export type TelemetrySpec = {
  /** Where its ledger comes from, in a phrase ("OpenTelemetry events, joined to the transcript"). */
  source: string;
  /** What one ledger row is: one model request, or one turn of several (its own report is per turn). */
  grain: "request" | "turn";
  /** Every model call of a run reaches the ledger, a tool's own and a compaction's included, so a run's rows add up to
   *  its usage totals. The usage-complete invariant holds each such harness to it. */
  complete: boolean;
  /** What its ledger can't say, each in a phrase ("cost", "tool durations"). */
  gaps: string[];
  /** It sends OpenTelemetry logs itself: its commands run under `radar telemetry-sink` (kit: withTelemetry), which
   *  receives them on a local port and keeps what `record` makes of each event, filed by the session it names. `env`
   *  turns its exporter on; the sink adds OTEL_EXPORTER_OTLP_ENDPOINT, and puts the endpoint in place of `{{otlp}}`
   *  in the command for a harness that takes it as an argument. */
  otlp?: {
    env: Record<string, string>;
    record(e: OtlpEvent): { session: string | null; record: TelemetryRecord } | null;
  };
};

export interface Harness {
  readonly name: HarnessName;
  /** Whether the harness's CLI is installed. */
  available(): boolean;
  /** Runs one prompt to completion, without a terminal, and returns the final text and usage. */
  runHeadless(spec: RunSpec): RunResult;
  /** The argv that starts an interactive session (run in a Herdr tab) with Radar's context and guardrails. */
  interactiveCommand(spec: InteractiveSpec): string[];
  /** A worker's unattended run: the command, its stdin, and a parser that turns each line of its event stream into
   * something readable for the tab and, at the end, the usage. Exits when the work is done. */
  streamCommand(spec: InteractiveSpec): StreamCommand;
  /** The requests and tool calls of a finished session it ran in `cwd` (its id from the stream's `session`, or a
   *  headless run's), for the usage ledger. A harness that can't say leaves it out. */
  ledger?(cwd: string, session: string, o?: LedgerOpts): Ledger | null;
}

/** One line of a harness's event stream, read by its adapter. `error`: why the harness says the run failed, in its
 *  words; "" when a turn completed, which clears an earlier one (StreamFold, src/harness/kit.ts). `usage`: the run's
 *  totals so far. `final`: its answer so far. `context`: a main-thread request's context at its start (input + cache
 *  read + cache write tokens), with the request's id when the harness gives one (several events can carry the same
 *  request), for a running agent's live context (src/usage/live-context.ts). */
export type StreamEvent = {
  print?: string;
  usage?: Usage;
  model?: string;
  final?: string;
  error?: string;
  session?: string;
  context?: { tokens: number; id: string | null };
  /** The run's shaped reply (RunSpec.reply), when the stream carries it. */
  reply?: unknown;
};
/** `quiet`: lines on its stderr that are never the reason it failed (Codex's "Reading additional input from stdin"). */
export type StreamCommand = { argv: string[]; input?: string; parse: (line: string) => StreamEvent | null; quiet?: RegExp };

/** Arguments every hook invocation needs: how to run radar, and which harness is calling. */
export type HookCmd = (event: "pre-tool" | "post-tool" | "prompt" | "stop", harness: HarnessName) => string;

export const onPath = (bin: string) => spawnSync("sh", ["-c", 'command -v "$1"', "sh", bin], { stdio: "ignore" }).status === 0;

/** The model a spec runs: its route's (null is the harness's default), else the `models` setting for its tier. */
export const specModel = (cfg: Config, h: HarnessName, spec: { tier: Tier; model?: string | null }) =>
  spec.model !== undefined ? spec.model : modelFor(cfg, h, spec.tier);

export function modelFor(cfg: Config, h: HarnessName, tier: Tier): string | null {
  const m = cfg.models[h]?.[tier];
  return m ? m : null;
}
