# Plan: replies with a shape, and Radar's commands as tools

Status: steps 1 to 3 built (2026-12-09): replies with a shape, the `tools` module, and pi's MCP bridge. Step 4 is next.

## The problem

Radar talked to agents through text it then had to guess at.

- **Replies.** A one-shot role (the review gate's reviewers and verifier, ingest, inbound triage, voices, the fresh-eyes reviewer) was told "reply with only JSON", and `parseJsonReply` cut from the first `{` to the last `}`. A reviewer that wrote a sentence with a brace after its JSON failed the parse, on every model family, and some replied in prose alone. Each failure dropped a reviewer from the gate. And a reply that parsed with no `findings` counted as "no defects".
- **Commands.** Agents act on Radar by typing `radar …` in their shell, working out the arguments from help text. Workers' recorded tool calls show many runs of `radar help` and `--help`, and `radar` commands refused for a wrong argument. The commands they use most are `done`, `pr show`, `get ticket`, `search`, `note`, `new` and `finding`.

Both are what function calling solves: the model fills in arguments of a shape Radar defines as a JSON Schema, they're checked, and a model that gets them wrong is told what's wrong while it can still fix it.

## The rule: a power drill, never a requirement

Tools make an agent faster; they never become the only way to do its job. Every tool is a command an agent can still type, judged by the same rules, so taking the tools module out leaves every role working through its shell. Nothing in a role's prompt or Radar's code depends on a tool being there. Replies are the one exception by nature (they're how Radar reads an answer), and they degrade instead: a harness that can't hold a reply to a schema is asked for it in the prompt.

## What the harnesses can do (tested 2026-12-09)

- **Claude Code**: `--json-schema <schema>` with `--print`. It gives the model a `StructuredOutput` tool; the value is `structured_output` in `--output-format json`, after any number of tool calls and with no other tools (`--tools ""`). Text the prompt asked for beyond the schema is dropped. Tested on Haiku. The hook sees `StructuredOutput` as a tool call (the policy's `other`, allowed).
- **pi**: no schema flag, but an extension can `registerTool` with a JSON Schema, which pi checks, and `terminate: true` ends the run on the call. Tested on Gemini 2.5 Flash through OpenRouter: the run ended at the call, no text after it. `--tools` replaces pi's whole selection, extension tools included, so the reply tool is named there.
- **Codex**: `codex exec --output-schema <file>` (OpenAI's docs). Not tested: the workspace was at its spend cap. Its strict mode needs every property required, which Radar's optional fields aren't.
- **Grok Build**: `--json-schema <schema>` (its `--help`). Not tested.
- pi and Codex wait for stdin unless it's closed; Radar's headless runs close it.

## 1. Replies with a shape (built; core, in the harness layer)

- `runRole(c, { …, reply: Schema })` with a TypeBox schema the caller owns returns `reply`, checked. Field descriptions live in the schema, so role prompts say "Answer in the shape your task gives" instead of spelling JSON out.
- `Supports.reply` on each adapter: Claude Code passes `--json-schema` and reads `structured_output`; pi gets `RADAR_REPLY_SCHEMA` (a file removed when the run ends), Radar's extension registers `submit_reply` from it, and the adapter reads that call's arguments from the stream. Codex and Grok Build say `false` until tested.
- A harness without it is asked in the prompt (`replyAsk`, the schema itself), and the answer is read from the text: every complete JSON value in it, strings and escapes respected, fenced `json` blocks first.
- Either way `readReply` takes the first value that fits the schema (`Value.Check`). None fits: the run fails with the schema's first complaints, and its caller treats it as a failed run (the gate gives the reviewer's place to the next model).
- No text is cut out by hand any more: every one-shot role passes a reply shape. The shapes: `src/review/replies.ts` (a reviewer's findings and the verifier's verdicts, used by `src/review/gate.ts`), `src/ingest/ingest.ts`, `src/ingest/inbound.ts`, `src/voices/voices.ts`, `src/stance/evals.ts`.

## 2. Radar's commands as tools (built; the `tools` module)

- **One definition.** A command declares `tool` (`src/cli/command.ts`): a `doc` the model reads, `params` as a TypeBox object (each property a flag; those in `pos` its words, in order). Seven commands have one: `done`, `note`, `search`, `new`, `ask`, `finding`, `pr show`. A module's commands (`MODULE_COMMANDS`) become tools the same way.
- **One server.** `src/tools/` adds an MCP server, `radar` (`radar tools serve`, stdio), through `MCP_SOURCES` to every role that has `bash`, with the run's home, role, ticket and epoch in its environment (`McpLocal.env`; Codex doesn't pass its own environment to servers). Tools reach agents as `mcp__radar__<command>` (`pr show` is `pr_show`). Claude Code and Codex get it as they get any MCP server; a local worker's run now gets its role's MCP servers too (`src/conductor/worker.ts`), the attended lead already did. pi gets it through Radar's MCP bridge (step 3, built). A worker on another machine doesn't (its commands go through the hub), nor does Grok Build.
- **Judged as the command it runs.** `CALL_AS` (`src/policy/policy.ts`) lets a module say a call stands for another: the tools module maps `mcp__radar__<tool>` to the shell command `radar <command> --flag=value -- words`, so the policy, the modules' guards, the stuck check and the ledger all see the command. Command words stay unquoted for the policy's rules; values are quoted. Each call is judged by the policy and guards again before it runs, so a harness whose hook doesn't see MCP calls gets no way around them, then runs as `radar …` with the run's environment, and the server hands back its output.
- **Never out of date.** The server lives as long as the agent's session, and a stdio server can't restart in place: one that exits is gone for the session (Node has no `exec`, and clients don't start a stdio server again). So it keeps no rule of its own past the JSON-RPC framing: each call runs as `radar tools call` (hidden) in a fresh process, which checks the arguments, judges the command and runs it in that process (`dispatch`, `src/cli/dispatch.ts`), all with the code on disk. When the code on disk changes (`codeStamp`: package.json's version and the newest file in the tree it runs from), it says `notifications/tools/list_changed` after the next call and lists the tools from `radar tools list` (hidden) from then on.
- **Taking it out.** Without the module: no server, no `CALL_AS` entry, no paragraph in the lead's manual, and `tool` on a command is unused data. Agents type the commands, as before. `pnpm check:removable` checks it.

## Order of work

1. Replies with a shape. **Built.**
2. The tools module, seven commands. **Built.**
3. pi's MCP bridge. **Built** (`defaults/harness/pi/radar-mcp.ts`; `docs/plans/services.md` section 9, b2): Radar's extension starts each server named in `--radar-mcp` while it loads and registers its tools by name, so pi gets Radar's tools and every service's servers.
4. **More commands become tools** as they're touched, starting with `get` (its resources and filters as a schema), `pr edit`, `deps`, `handoff`. Each command's shell rules stay: a tool is judged as its command.

## Still to check

- Codex's `--output-schema` and Grok Build's `--json-schema` after tool calls, on a cheap model, once each has usage left; then `Supports.reply` for each (Codex needs its strict-mode schema form).
- Whether Codex's hooks see MCP calls (the server's own check covers it either way).
- What Claude Code reports when the model never calls `StructuredOutput`.
- Whether agents use the tools over the shell, from the ledger: `radar help` calls and refused `radar` commands per run, before and after.
