# Services

A service is something outside the code that Radar connects to for the person: Google, Linear, Slack, Intercom, an MCP server. Each built-in one is a folder, `src/services/<id>/`, and everything that knows how that service works lives in it: its API calls, its sign-in, its data handling. The rest of Radar reaches it only through the `Service` contract in `service.ts` and the registry in `index.ts`. Services as a whole are a module, `services` (`module.ts`, `docs/ARCHITECTURE.md`, "Core and modules"): nothing outside this folder imports it, and Radar works without it. `BUILT_IN` in `index.ts` is the services module's own registry, the same pattern as harness adapters and git hosts. `test/architecture.test.ts` refuses an import of a service's folder from anywhere else (the registry aside), and services don't import each other.

`module.ts` is how the services reach core, all through extension points: commands (`MODULE_COMMANDS`, `HELP_SECTIONS`), web routes (`UI_ROUTES`), the outbox's inbox items (`INBOX_SOURCES`), the lead's briefing, its "Needs fixing" and manual (`BRIEFING`, `SETUP_PROBLEMS`, `OPERATING`), news (`NEWS`), polling (`CONDUCTOR_JOBS`), MCP servers by role (`MCP_SOURCES`), the read-only MCP check and `service_call` records (`TOOL_GUARDS`), and the commands only the person runs (`BASH_RULES`). Take the module out and none of these has anything from it.

## What Radar gives a service

| Piece | Where | What it does for the service |
|---|---|---|
| The contract | `service.ts` | The `Service`, `Action`, `Source` and `SetupIO` types; schedules, options, status, checks; `flagOf`, `needFlag`, `textFrom` for reading an action's arguments |
| Commands | `cli/actions.ts` (and `cli/` for `radar connect`, `services`, `mcp`, `outbox`) | Each action becomes `radar <id> <verb>`, placed in `radar help` from its own `help`; `radar <id>` lists them |
| Connecting | `radar connect <id>` | Runs the service's `setup` with the terminal's prompts and browser, then its `check`, and records the result |
| Who may run what | `actions.ts` | The person and the lead run any action; a role named in `readers`, or whose own file names the service (`services: [id]` in its role), runs the read ones; nobody else. Each write is a `service_call` event |
| The lead's briefing | `brief.ts` | While it's connected: its `brief`, the commands the lead may run and its MCP tools, under *Connected services*. Not connected: nothing |
| Polling | `pollServices` | Runs each source on its schedule inside the person's hours, keeps its cursor, records each run and failures (which show in *Needs fixing*) |
| Pipelines | `pipelines.ts`, `src/pipelines/` | What a source hands its finds to (`c.pipes.meeting(…)`): a core contract (`PIPELINES`) another module fills (ingest reads meetings and triages messages), passed in by whoever polls, so a service never imports one. Without a module that takes a kind, its finds are left alone |
| MCP servers | `mcp` | `server(db)` says what it is and how it signs in, harness-neutral (`McpServerSpec`, `src/harness/mcp.ts`: a URL with `auth` none, header, radar (Radar's OAuth sign-in, through `radar mcp-proxy`) or oauth, or a local command), and each harness adapter turns it into its own config. Given to the roles named, and to any role whose own file names it (`mcp: [name]`; the policy refuses a role's call to a server it wasn't given); `reads` decides which tools only read (the hook records the rest, and refuses them while `access` is read); `authHeader` answers `radar mcp-auth` |
| Scripts | `mcp-client.ts`, `script-use.ts`, `cli/mcp/call.ts` | `radar mcp tools|call` reach a connected MCP server signed in as an agent's would be; a read action's `run` may return `{ text, data }`, and `--json` prints the data. A plugin's command (RADAR_PLUGIN, RADAR_PLUGIN_SERVICES from `radar plugin run`) may use the services the person approved for it (`radar plugin approve`), at the access approved, whichever role runs it; nothing else |
| Your own MCP servers | `custom.ts` | Every server in the config's `mcpServers` as a service, with no folder: `radar mcp add` |

## Adding one

1. Make `src/services/<id>/index.ts` exporting its `Service`, and add it to `BUILT_IN` in `index.ts`. Split the rest by what it does (`auth.ts`, an API client, one file per source): `google/` is the example.
2. Fill in the contract:
   - `id`, `name`, `doc` (a line for the Services page), `connect` (how to connect it, in a line).
   - `secrets` (vault names; connected when all exist) or `connected`.
   - `setup(c, io)` if connecting takes more than one secret: say the steps, ask for values with `io.ask`, open a sign-in with `io.open`, store what it gets with `setSecret`. It returns what to print.
   - `check(c)`: one cheap call that proves the credentials work, and who it's connected as.
   - `brief`: what the lead is told while it's connected. Say what it gives and when to reach for it, in the lead's terms.
   - `actions`: each `{ verb, access, help, run }`. `help` is the whole `radar help` line from `radar <id> <verb>` on. `run` gets the arguments after the verb and returns what to print; throw a `ServiceError` for anything the person should read as it is.
   - `readers`: roles besides the lead that may run its read actions (a researcher reading customer conversations).
   - `sources`: what the conductor polls, handing what it finds to `c.pipes`. Short and network-only: anything slow belongs in a pipeline.
   - `options`: choices the person makes on its page (`radar services set <id> --<key> <value>`).
   - `mcp`: a hosted MCP server it brings, with `reads` and, for a vault credential, `authHeader`.
3. A pipeline a source needs that doesn't exist yet goes in `Pipelines` (`src/pipelines/pipelines.ts`, with a do-nothing default in `pipelinesFor`) and is filled by the module that does the work, not in the service.
4. Test it against fakes (`test/services.test.ts` fakes Google's endpoints with `globalThis.fetch`). `test/services-contract.test.ts` checks every built-in service keeps the contract.
5. Document it on the docs site: a page of its own in `docs/site/integrations/` (listed in that folder's `meta.json`), a row in the overview on `tools-and-services.mdx`, and a row in "Where your data goes" (`docs/site/insights/your-data.mdx`); then a file in `changes/` for the changelog.

## Rules

- Agents never hold a service's credential. An action reads it from the vault when it runs; an MCP server gets it through `radar mcp-auth` or `radar mcp-run`.
- Nothing about a service is hard-coded elsewhere: not its name in the lead's prompt, not a policy rule, not a special case in the hook or the CLI. If the contract can't say something a service needs, grow the contract.
