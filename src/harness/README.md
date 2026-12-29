# Harnesses

A harness is an agent runtime Radar drives: Claude Code (`claude/`), pi (`pi/`), Codex (`codex/`), Grok Build (`grok/`). Each has a folder: `index.ts` for the adapter, `telemetry.ts` for how its usage reaches the ledger, and whatever else is its own (Claude Code's `transcript.ts`). Each is one adapter (`HarnessAdapter`, `harness.ts`) listed in `ADAPTERS` (`registry.ts`). An adapter declares facts about its harness: its flags, its stream's shape, its hook format, its words for being down, where it writes a session. The behaviour lives in core and in the kit (`kit.ts`), the same for every harness. Nothing outside an adapter branches on a harness's name: it asks the adapter.

How configurations, connections and roles pick a harness is in `docs/MODELS.md`. This page is about writing an adapter.

`ADAPTERS` is one of core's registries, the pattern modules follow (`docs/ARCHITECTURE.md`, "Core and modules"): an adapter fills in a contract, and core reaches it only through `adapter(name)`. Modules reach a harness the same way, never by name. What a module gives an agent, such as MCP servers through `MCP_SOURCES` (`mcp.ts`), arrives in the `RunSpec` in one harness-neutral shape, and the adapter turns it into its harness's own config.

## What every harness must do

These are the contract in `AGENTS.md`. `test/harness-contract.test.ts` checks them for every adapter in `ADAPTERS`, a new one included.

- **Pass the model, connection and effort it's given.** `modelArg` says what `--model` gets. `connections` declares the connections whose key Radar gives or withholds, and `connectionEnv` follows from them. `efforts` lists the levels it takes, and `effortArg` maps any other level to the nearest one below.
- **Send every tool call through Radar's hook.** The pre-tool hook is `hookCommand("pre-tool", <name>)` (`src/lib/self.ts`). If Radar can't run at all, it exits 2, which refuses the call. Its matcher must let no tool past (`*`, `.*`, or none). An extension that asks `radar hook pre-tool` and blocks when that fails is also fine (pi's `defaults/harness/pi/radar-guard.ts`). Load the hooks for each run: Claude Code takes `--settings`, Codex takes `-c`, Grok Build takes `--plugin-dir`, pi takes `--extension`. Never write the person's own config. Answer in the harness's format through `hook`: `claudeHooks()` already speaks Claude Code's format, which Codex and Grok Build follow.
- **Give the role's tools as an explicit allowlist.** A role with no tools gets none, never the harness's defaults (Claude Code's `--tools ""`, pi's `--no-tools`, Grok Build's `--tools todo_write`, since Grok Build has no empty allowlist). Use the ids the flag takes: Grok Build's `--tools` takes ids like `run_terminal_cmd`, not the names its hooks report. A name that matches no tool leaves every tool available. If the harness has no allowlist, its tools follow from other settings, as Codex's do from its sandbox and web search.
- **Deliver mid-run messages.** `hook.steerOn` says which reply a `radar tell` message rides on: `allow` on pre-tool, or `postTool`.
- **Deliver the lead's news as its turn ends.** `hook.stop(news)` answers so that the agent carries on with the news. See "How the lead hears news" in `docs/ARCHITECTURE.md`. Fire the stop hook only when a turn really ends (an idle beat says `idle: true`), and the prompt hook when a message reaches the agent: together with pre-tool they are how Radar knows its own session is answering, whatever the harness says (`src/lead/pulse.ts`). A session that sat on a message for five minutes with neither gets its connection checked and may be moved on.
- **Report a failed model call as a failure.** The stream parser gives an `error` in the harness's own words, and `error: ""` when a turn completes. pi and Codex can exit 0 after a failed call, so the exit code is not enough. If the harness has its own words for a usage limit, a lost login, when a limit resets, or a limit that is one model's own (it says to switch models), declare them in `down`.
- **Stay isolated.** `env` (an `AgentEnvSpec`, `src/lib/agent-env.ts`) lists the variables its own login needs, and nothing else from the person's shell reaches it. A config file that could change where the work goes (a model provider, MCP servers) is ignored or pinned. The interactive command must be as isolated as the headless one: Codex's interactive app rejects `--ignore-user-config`, so it pins `model_provider`, switches off the person's MCP servers by name, and runs `--no-daemon`.

## What a harness may also do

Each of these is a flag in `supports` or an optional field. Radar decides by them and never asks a harness's name.

| Capability | Declare | Without it |
|---|---|---|
| A hard veto | `supports.veto: "hard"`: a hook the harness obeys before a tool call runs | `"advisory"` or `"none"`: it still runs, but the Models page and `radar models` warn on every role that changes files (`vetoWarning`) |
| Steering | `supports.steer`, and `hook.steerOn` | `radar tell` messages wait for the ticket's next run, in its context |
| Tool results | `hook.toolEnds`: post-tool runs after every call pre-tool let through, failed ones included (`claudeHooks` assumes it; pass `toolEnds: false` if the harness's post-tool misses calls). The contract test checks post-tool is wired | the silence watchdog can't tell a long call in flight from an agent gone quiet, so a silent build is stopped at `workerIdleMinutes`, not `workerToolMinutes` |
| Effort | `supports.effort`, and `efforts` | no effort is passed, so the harness uses its own default |
| Cost | `supports.cost`: the stream's `usage.costUsd` | tokens only, priced from the catalog when the model is known |
| Rate limits | `supports.rateLimits` | Radar learns about a limit only when a run hits it |
| Resume | `supports.resume`, and a `sessionLog` whose `file` takes Radar's session id | `radar lead` starts a fresh conversation each time |
| Background commands | `supports.background`: the agent keeps a command such as `radar events --wait` running in the background | nothing yet: no code reads this flag today, so it only describes the harness |
| MCP servers | `supports.mcp`: it takes `RunSpec.mcp`, the servers modules give the role through `MCP_SOURCES` (connected services', and the tools module's `radar` server), in the shape of `McpServerSpec`. Turn each into the harness's config with the helpers in `mcp.ts` (`claudeServer`, `localLaunch`, `proxyLaunch`, `mapServers`), so a credential reaches a server only through `radar mcp-auth`, `radar mcp-proxy` or `radar mcp-run`, never a file, an argument or the agent's environment | roles run without MCP servers, and its switch says so (`harnessNotes`) |
| Replies with a shape | `supports.reply`: a one-shot run held to `RunSpec.reply` (a JSON Schema), its value handed back as `RunResult.reply` (`StreamEvent.reply` from a stream) | the shape is asked for in the prompt and read from the answer's text (`src/harness/reply.ts`); either way core checks it |
| Lead switching | `sessionLog`: where an attended session is written (`file`) and how to read a line (`message`) | the lead isn't switched mid-conversation when its connection goes down (workers still hold) |
| The Radar panel | `sessionLog.parts`: what a line carries for showing the conversation (text, tool calls, their results); the kit's `chatParts` reads Claude Code's and pi's logs | the web UI's Radar panel shows only the messages it sent, and says why |
| Limit checks | `limitCheck(connection, model?)`: the cheapest request a connection can make, on the held model when the hold is one model's | a held connection waits for its reset, with an hourly probe; a lead that stops answering moves on its silence alone, and comes back no sooner than half an hour later |
| Carry-over without a log | `typedLog(cwd, {since})`: what was typed into its sessions in a folder since a time, for a harness with no readable `sessionLog` (Grok Build's prompt history) | when the lead leaves it, the next session carries only what the lead did, from the event log |
| Usage ledger | `Harness.ledger(cwd, session, { idleMs, now, env })`: requests and tool calls from a session, from what its `telemetry` declares (below). Each request may carry `est` (its window by category, raw characters ÷ 4, from `src/usage/categories.ts`), `gen` (its output's reasoning, answers and call arguments) and `settled` (folded once its tool results are in, for Radar's own session, which is read while it goes on). Each tool may carry the `skill` it loaded. A report kept by session id rather than by checkout (Grok Build's per-turn usage.json) can be read with no session log, so a lead on it is counted too; a row may be a turn (`grain: "turn"`, with `context` its requests' average window) | each run is one summary row in the ledger (its usage totals and tags); with no `est`, a request's categories stay "not split" |
| Auto-compaction | `autoCompact(window, env)`: the context size at which the harness compacts on its own, when its settings say | the run's view uses the fullest window seen before a compaction on the same configuration, or draws no point |
| A worker note | `workerNote`: a limit of the harness that Radar can't lift, and the way around it | nothing extra is said |

`sessionLog.file` gets the id Radar started the session under, for a harness that takes one (Claude Code and pi). It also gets `since`, for a harness that names its own session: Codex's log is the first rollout begun in the lead's folder after that time. Grok Build declares no `sessionLog`: it keeps a conversation in a content-addressed store Radar can't read line by line. It declares `typedLog` instead.

Every adapter declares `tui`: the key that sends what's in its interactive input box (Herdr's key names) and how to read that box from its screen (`input(screen)`: "" when empty, null when none shows). The screen comes with its styling (SGR escapes). The kit's `promptBox()` reads the `>`/`❯`/`›` prompt line the agent TUIs draw, bottom up, and takes text drawn faint there (a placeholder, Claude Code's suggested next prompt) as an empty box; `plainScreen()` and `styledCells()` are there for an adapter that reads its own. Radar types into the lead's tab only through it (`deliverToLead`, `src/lead/deliver.ts`).

## Telemetry: how a harness's usage reaches Insights

Every adapter declares `telemetry` (a `TelemetrySpec`, `harness.ts`): where its ledger comes from (`source`), what one row is (`grain`: a request, or a turn for a harness that reports per turn), whether every model call of a run reaches it (`complete`: a tool's own calls, a compaction's and a cache refresh's included, so a run's rows add up to its usage totals; the usage-complete invariant holds each such harness to it), and what it can't say (`gaps`). `test/telemetry.test.ts` checks every adapter declares it, and that one with `otlp` starts its worker under the sink.

The ledger's shape is the same for every harness: a `TelemetryRecord` per request or tool call (`telemetry.ts`), numbers and ids only, kept per session in `<home>/telemetry/<harness>/<session>.jsonl` until `ledger()` reads it, and removed after two weeks (`pruneTelemetry`). `telemetryLedger` turns records into ledger rows; `mergeTelemetry` completes a transcript's rows with the requests only telemetry has, joined by request id and placed under the tool call that was running when each was made. For a request both have, telemetry's token counts stand, since a transcript can keep the counts a request opened with. A request made by something other than the agent's own turn carries `via` (`web_search_tool`, `compaction`, `cache_warm`), recorded on the `requests` row.

There are three ways to fill it, by what the harness offers:

- **It sends OpenTelemetry logs** (Claude Code, Codex): declare `otlp`, with the `env` that turns its exporter on and `record`, which turns one `OtlpEvent` into a record and names its session. Wrap every command with `withTelemetry` (kit). It runs under `radar telemetry-sink` (`telemetry-sink.ts`), which listens on a free local port, points the harness at it (`OTEL_EXPORTER_OTLP_ENDPOINT`, and `{{otlp}}` in an argument for a harness configured by flags, as Codex is), files each event's record, forwards SIGTERM, SIGHUP and SIGQUIT (SIGINT reaches the agent from the terminal), kills an agent still running 4 s after a stop, and exits as the agent did. Without a port the agent runs without telemetry. Pass `key` (Radar's session id) when the harness names its sessions itself (Codex's interactive app), so the lead's fold finds it by Radar's id. `ownCommand` unwraps it. The sink takes OTLP/JSON only.
- **It has extensions** (pi): ship one that writes records itself (`defaults/harness/pi/radar-usage.ts`), given the folder by a flag (`telemetryDir`).
- **It keeps its own report** (Grok Build's `usage.json`, a transcript): read it in `ledger()`, and say in `gaps` what it misses.

The stream parser should still name the session (`StreamEvent.session`) and count every model call it sees in `usage` (pi's `compaction_end`), since holds and spending caps read the run's totals.

## What core does for every adapter

- **Choosing a configuration.** `routesFor` and `pickRoute` choose one, checking `layerOff` (the person's switches) and the holds on each connection. `runRole` does the same for a one-shot, or runs a configuration it's given (the gate's Codex) only if `routeBlocked` allows it.
- **Context and guardrails.** Radar compiles the system prompt and first message itself. Every tool call goes through one policy function, and the hook entry point reads and answers in the harness's format through `hook`.
- **The stream** (`StreamFold`, `headlessFromStream` in `kit.ts`). From the event stream it takes the answer, usage, model and session, and decides whether the run failed. The last turn decides. A worker's tab and a headless run read the stream with the same parser, so they can't disagree.
- **The agent being down** (`down.ts`, `holds.ts`). It recognises the providers' own wording ("429", "quota", "invalid api key") plus each adapter's `down`. It holds the connection, or only the model when the limit is that model's own (`down.model`, `isModelLimit`), works out when the limit resets, and probes after.
- **Environments** (`kit.ts`). `runEnv` builds a run's environment: the allowlist, the login's variables, the caller's, then `hookEnv` (`RADAR_HOOK_CMD`, `RADAR_ROLE`, `RADAR_TICKET`). `vaultConnectionEnv` gives a connection's key from the vault and withholds the shell's, from `connections`.
- **Effort and tools.** `effortArg` and `nearestEffort` map effort levels. `ToolAliases` with `harnessTools`, or `mappedTools`, map Radar's tools to the harness's own names.
- **The lead's fallback** (`src/lead/fallback.ts`, `src/lead/sessions.ts`). It watches the session log, switches the lead when a failed call says the agent is down, and checks the log once more when the lead exits by itself. It carries the conversation over to the next configuration, and goes back to the first one once its limit is shown gone, at a quiet moment in the lead's tab.
- **Records and docs.** Core records usage and holds, adds the docs site's harness page (`docs`), and adds the caveats beside the harness's switch (`harnessNotes`).

## Adding a harness

1. Copy `src/harness/grok/index.ts` to `src/harness/<name>/index.ts`. Most of it is description.
2. Declare what it is: `name`, `label`, `install`, `docs` (start at `"Community"`), `notes`, `supports`, `efforts` and `env`.
3. Declare how it starts. `create` returns a `Harness` with `runHeadless`, `streamCommand` (a worker's stream: the argv, its stdin, and a parser) and `interactiveCommand` (the lead's tab). If it streams events, take `runHeadless` from `headlessFromStream` so that you write one parser. Pass the model (`modelArg`), the connection and `effortArg(efforts, spec.effort)`. Build the environment with `runEnv`.
4. Declare its tools (`ToolAliases`, or a table for `mappedTools`) and its hooks (`claudeHooks()` if it follows Claude Code's format, or a `HookIO` of its own). Wire the pre-tool hook through `hookCommand`.
5. Declare its `telemetry` (above), and capture it on every path: headless, the worker's stream, and the interactive command.
6. Declare its interactive screen (`tui`: `promptBox()` from the kit, unless its input box or submit key differ).
7. Declare what it reads from the harness itself (`discover`, `modelInfo`, `pickByDefault`, `dataUse`, `legacyRoute`), its `connections` if Radar gives or withholds their keys, and `hubSecret`.
8. Declare its words: `down` for what it says at a limit, when its login is gone, when a limit resets, and when a limit is one model's (`model`). Capture them from the harness itself (see below), not from memory.
9. If its sessions can be read, declare `sessionLog`, and turn on `supports.resume` only if the log takes Radar's id.
10. List it in `ADAPTERS` (`registry.ts`).
11. Add its entry to `FIXTURES` in `test/harness-contract.test.ts`: a stream that failed, one that recovered, its down words, and session-log lines. The contract tests fail until the entry is there. Add a test file of its own for anything particular to it (`test/grok.test.ts` is an example).
12. Add a `<Harness name="<name>">` block to each `<HarnessTabs>` in `docs/site/quickstart/index.mdx`. The docs build fails without one.

If the new harness needs a change outside its folder, grow the kit or the adapter interface rather than adding a special case.

## Verifying safely

- Run Radar against a scratch home: `RADAR_HOME=$(mktemp -d)`. Never touch the person's `~/.radar` or the harness's own config folder.
- Read the CLI's `--help`, and run it signed out with a temporary config folder (`CODEX_HOME`, `GROK_HOME`, `CLAUDE_CONFIG_DIR`, `PI_CODING_AGENT_DIR`). This gives you its real words for a lost login, and the shape of its stream and session log, without spending anything. Copy them exactly into the fixtures.
- Spend money only on purpose: use a cheap model and a scratch home, never the person's.
- Check that the hook loads before trusting it: `RADAR_HOME=$(mktemp -d) node bin/radar.js hook pre-tool --harness <name> </dev/null`.
- Run `node --test test/harness-contract.test.ts`, then `pnpm check`.
