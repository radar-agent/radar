# Plan: services and secrets

Status: built: the vault, clean agent environments, the redactor and exposure detector, the clock and commitments, meetings from files (`radar ingest`, the drop folder, the web UI drop), the service framework and `radar connect`, Google (Drive meeting notes and the calendar), Linear through its hosted MCP server, any MCP server you connect (`radar mcp add`), a folder per service (`src/services/README.md`), Google Docs writes, Slack with the first writes (grants and the outbox), Intercom, and Radar holding MCP sign-ins for every harness (`radar mcp login`, `radar mcp-proxy`, pi's MCP; see "MCP sign-ins belong to Radar"). The services framework is itself a module (`src/services/module.ts`, `docs/plans/modules.md`). Next: cases (docs/plans/inbound.md), MCP presets as data and a Sign in button in the web UI, subscriptions, a GitHub module and Gmail.

## The problem

An assistant that runs your week needs your services: Slack, Linear, GitHub, Datadog, Sentry, Intercom, HubSpot, meeting notes and transcripts (often in Google Drive or Notion), and the calendar. The easy way to wire them up (one `.env` file holding every key, a script per integration, connectors that only work in an interactive session) doesn't work for an open-source package:

- Onboarding means reading comments in `.env` to learn which scopes each key needs, and a dead key fails silently.
- When each integration is a script with its own way of loading keys, adding one means writing code in the app.
- Connectors that exist only in an interactive session stop delivering the moment nobody is at the keyboard, so the inputs Radar depends on to run the week quietly stop.
- Keys reach agents. An agent started with your whole environment has every token your shell exports, one `printenv` from a transcript.

## What we want

1. **Connecting a service is one guided step**, in the terminal or the web UI, with no code and no hand-edited files.
2. **Agents never hold a credential.** They get *capabilities* (search Linear, DM the person on Slack), and Radar makes the call. Tokens stay out of transcripts, shell history, logs and the agent's environment.
3. **A service is one folder.** Each one describes itself (what it needs, what it can do, what it emits), so adding one is a new folder, not changes across the app, and the web UI renders its setup and settings from that description.
4. **You can see and steer every service** in one place: connected or not, healthy or not, last used, what it's allowed to do, and what should happen when it reports something.

## What other harnesses do (researched 2026-11-27)

| Tool | Where secrets live | Do agents' shells inherit them? | Redaction |
|---|---|---|---|
| Claude Code | OS keychain for its own login and MCP OAuth | Yes by default; `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` strips them from Bash, hooks and stdio MCP (by name and value) | Sandbox can **mask** a variable: commands see a placeholder, and the sandbox proxy swaps the real value in only for listed hosts (needs experimental TLS termination) |
| Codex CLI | `auth.json` or keyring; MCP via `bearer_token_env_var`, `http_headers_helper`, OAuth | Yes; `shell_environment_policy` can limit it, but the KEY/SECRET/TOKEN filter is off by default | None documented |
| Copilot coding agent | A `copilot` environment in GitHub; only `COPILOT_MCP_*` names reach MCP config | Yes | None documented |
| Cursor cloud agents | Three tiers: plain variable, **runtime secret** (replaced with `[REDACTED]` in tool results, transcript and commits), build-only secret | Yes | Yes, for runtime secrets |
| OpenHands | Settings > Secrets; the SDK injects a secret only into the command that references it | Per command | Masks values in command output |
| Devin | Bound to a command only when needed; optional approval before each use | Per command | Not documented |
| Docker MCP Gateway | `docker mcp secret set` (stdin, never history) into the OS keychain | Only that MCP server's container gets it | n/a |
| 1Password `op run` | `op://` references resolved at launch | The child process only, for its lifetime | Masks output by default |
| Infisical Agent Vault | A proxy holds the real credentials; the agent gets a placeholder and goes through `HTTPS_PROXY` | No | The proxy swaps placeholders per host |

Two facts from the research shape the design:

- **Most of these services now have hosted MCP servers with OAuth** (Notion too; Google is still to check): Linear, Sentry, Datadog, HubSpot, Intercom and Slack (Slack's needs your own Slack app's client ID). The current MCP spec (2026-07-28) requires OAuth 2.1 with PKCE and resource indicators, and deprecates dynamic client registration in favour of client metadata documents. For those services, no API key has to exist at all.
- **Same-user agents have no hard boundary.** 1Password's and Infisical's own docs warn that a process running as you can read your other processes' environments and your local credential stores. Everything short of a separate OS user or a sandbox is a guardrail, not a wall. The design should make leaking hard and visible, and say plainly where the wall is.

## The design: Radar is the broker

Agents don't get keys. They get tools, and Radar is what holds the keys and makes the calls. That one choice gives us redaction, usage tracking, approvals and health checks in one place, the same for Claude Code and pi.

```
 you ── radar connect / web UI ──▶  vault (keychain, or 0600 file, or op://, or a command)
                                         │  read at call time, never exported
 worker (claude / pi)                    ▼
   └─ tool call ──▶ radar gateway ──▶ service ─────────▶ Slack / Linear / Datadog …
                     │ policy: may this role, on this ticket, do this?
                     │ approval: auto, or ask the person first
                     │ redact output, record the call (last used, counts, errors)
 conductor poll ──▶ service sources ──▶ events ──▶ subscriptions ──▶ actions (notify, file a ticket, wake the lead)
```

### 1. The vault

- **Where values live, in order of preference:** the OS keychain (macOS Keychain, libsecret on Linux, Windows Credential Manager); a reference to a secret manager (`op://vault/item/field`, or `cmd:<any command that prints it>`, which is how registry tokens already work); or, when there's no keychain, `~/.radar/vault.env` created 0600.
- **Values are written, never read back by anything an agent can reach.**
  - `radar secret set NAME` reads a hidden prompt or stdin.
  - The web UI has write-only fields.
  - `radar secret list` shows names, where each comes from, a masked tail (`…a1f3`), the last successful use and any expiry.
  - `radar secret import <path/.env>` moves an existing `.env` file's keys in and prints names only.
- **The policy engine refuses** reading the vault file, `radar secret get`, `security find-generic-password`, `op read`, `printenv` and `env` from agents.
- **Nothing secret goes in the database or the config.** Those hold names (`token: SLACK_BOT_TOKEN`), so both stay safe to share, back up or show in the UI.

### 2. Clean agent environments (first, whatever else ships)

Every agent launch goes through one function, `agentEnv()`, at all four places agents start today (the Claude and pi headless runs, the worker spawn, and the interactive lead).

- **Start from an allowlist**, not from `process.env`: PATH, HOME, USER, SHELL, TERM, LANG/LC_*, TMPDIR, SSH_AUTH_SOCK, HERDR_*, RADAR_*, plus anything the person adds in config (`agentEnv.pass`).
- **Set `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`**, so even the harness's own credentials (an `ANTHROPIC_API_KEY`, if that's how Claude is logged in) don't reach Bash or hooks.
- **Registry tokens stop riding in the worker's environment.** Radar's own install step keeps them. An agent that needs to install runs `radar deps -- <install command>`, which installs in its checkout with the tokens.
- **Same hygiene for config:** `.mcp.json` and `headersHelper` entries from the checkout aren't trusted. Radar passes its own settings with `--settings`, which Claude Code honours ahead of repo settings.

### 3. Redaction everywhere Radar writes

Radar knows every secret value, so one redactor (exact values, plus common token shapes: `xox[bp]-…`, `lin_api_…`, `ghp_…`, `sk-…`) runs on:
- logs;
- events;
- the worker tab's transcript;
- inbox text;
- everything the gateway returns.

The redactor replaces each match with `«SLACK_BOT_TOKEN»`.

Claude Code doesn't let a hook rewrite a Bash result. So for agents' own commands, a post-tool hook *detects* a secret value in the output, records a `secret_exposed` event, and puts "rotate SLACK_BOT_TOKEN" in your inbox. That is a backstop, and it says so.

### 4. A folder per service

A service is one folder with a declarative manifest and a little code:

```ts
export default defineService({
  id: "linear",
  name: "Linear",
  doc: "Issues and projects. Radar can read your issues, file tickets from them and comment.",
  auth: [
    { kind: "oauth-mcp", url: "https://mcp.linear.app/mcp" },               // preferred: no key at all
    { kind: "token", secret: "LINEAR_API_KEY", help: "linear.app/settings/api", scopes: "read" },
  ],
  check: async (ctx) => ctx.graphql("{ viewer { name } }"),                   // "connected as <account>"
  settings: { team: { type: "string", doc: "Default team for new issues" } },
  actions: {                                                                   // what agents and subscriptions can do
    search:  { access: "read",  input: {...}, run: async (ctx, i) => ... },
    comment: { access: "write", input: {...}, run: async (ctx, i) => ... },
  },
  sources: {                                                                   // what the conductor polls, batched
    assigned: { every: "2m", poll: async (ctx, cursor) => ({ events: [...], cursor }) },
  },
  events: { "issue.assigned": "An issue was assigned to you", "issue.commented": "..." },
});
```

- **Where services come from:**
  - built-ins in `src/services/<id>/`;
  - local ones in `~/.radar/services/<id>/`;
  - npm packages named `radar-service-*`, added with `radar services add <pkg>`.

  A service runs code, so it's enabled only by the person, never by a repo or an agent.
- **One service registry feeds everything** (`src/services/index.ts`, inside the services module): the CLI (`radar services`, `radar connect`), the web UI, the gateway's tool list, the conductor's polling, and the lead's briefing.
- **GitHub becomes a service too**, by moving today's PR follower behind the same interface. `prPowers` turns into that service's grants.

### 5. Connecting: `radar connect` and the web UI's Services page

- **`radar connect`** lists services:
  - connected ones, with health and last use;
  - ones that need attention;
  - ones available but not connected.
- **`radar connect linear`** walks you through it:
  1. It explains what Radar will do with Linear and the scopes it needs.
  2. It picks the best auth the service offers.
     - **OAuth:** it opens the browser. The redirect lands on Radar's local UI server (it already runs on 127.0.0.1), and the token goes to the vault.
     - **API key:** it opens the page where you make one and takes the key from a hidden prompt.
  3. It runs `check`, then shows "Connected as <your account> (read)".
- **Slack** (people can't share one workspace's app):
  - Radar ships a manifest template.
  - `radar connect slack` opens Slack's "create an app from a manifest" page with it filled in.
  - You install the app and paste the bot token.
  - The same app's client ID is what Slack's hosted MCP OAuth needs, so one app covers both.
- **The web UI's Services page** shows the same three groups as cards. Each service's page has five tabs:
  - **Connection:** auth, scopes, account, last check, re-test, disconnect.
  - **Permissions:** which roles may use which actions; for each write action, auto, ask first or never.
  - **Events:** what the service emits, and what to do about each.
  - **Settings:** the service's own settings.
  - **Activity:** recent calls with who, what, how long and the outcome, plus counts and rate-limit budget.
- **Health flows into the rest of Radar:** a failing check or an expiring token appears in "Needs fixing", in `radar doctor`, in the inbox, and in the lead's briefing, the way registry 401s do now.

### 6. The gateway: how agents use services

- **One stdio MCP server per worker: `radar gateway --ticket rd-x`.**
  - It exposes the enabled services' actions as tools (`linear_search`, `slack_dm_person`), filtered by the worker's role and that service's grants.
  - Claude Code and pi both get it.
  - Harnesses without MCP get the same actions as `radar svc linear search …`, through the same code path.
- **Every call:**
  1. The policy check: role, ticket, service grant.
  2. If needed, approval. A write marked "ask first" becomes an inbox item with the exact payload ("Post this to #development?"), the same pattern as review drafts today.
  3. The vault read, at call time only.
  4. The call.
  5. Redaction.
  6. An event (`service_call`) that feeds "last used", the Activity tab and usage counts.
- **For services with a hosted MCP server**, the service can proxy it: Radar holds the OAuth token and forwards the tools it allows. The agent sees Radar's gateway, never Linear's endpoint or token. This is the "agent gets a capability, not a credential" pattern from the proxies above, without TLS interception or a CA to trust, because Radar is the client, not a man in the middle.
- **Rate limits are handled once**, in the service (batched polls, budgets, backoff), the way the GitHub follower already does it, instead of eight agents each spending the budget.

### 7. Events and subscriptions: "when X, do Y"

- Sources turn polls into Radar events (`svc.linear.issue.assigned`, `svc.slack.mention`).
- A **subscription** says what happens next. Subscriptions are rows the person edits in the UI or with `radar create subscription`:

```
on:   svc.linear.issue.assigned          (or any Radar event: ask.created, pr.settled, ticket.review …)
if:   priority <= 1                      (a small filter over the event's fields)
do:   ticket.file  { repo: my-app, title: "{{issue.title}}", brief: "{{issue.url}}\n{{issue.description}}" }
   |  slack.dm_person { text: "{{summary}}" }
   |  lead.wake
   |  ignore
```

- Radar's own events can drive other services' actions, so "DM me on Slack when a worker asks me something or a PR is ready" is a subscription, not code.
- Defaults come with each service (Slack: DM the person on asks and escalations; Linear: file tickets for issues assigned to you, in backlog), so connecting a service already does something useful, and every default is visible and editable.

### 8. Data model

- `services`: id, enabled, auth kind, account, settings (JSON, names of secrets only), status (connected, needs_auth, error, disabled), last_ok_at, last_error, last_used_at.
- `service_grants`: service, action, role, mode (auto / ask / never).
- `subscriptions`: id, on, filter, action, args template, enabled, created_by.
- Calls and polls are events, so usage and activity are queries, not new tables. Source cursors use the existing `cursors` table.
- All of it is exposed through the resource registry, so the CLI and the web UI share one set of rules.

### 9. MCP sign-ins belong to Radar (built, but for presets as data and the web UI's Sign in button)

**The issue it solves.** A hosted MCP server that signs in with OAuth (`radar mcp add <name> --oauth`, and the built-in `notion`) is signed in by the harness: `/mcp` in Claude Code, `codex mcp login` in Codex, each keeping the token in its own store. Radar holds nothing. That broke the moment the lead started moving between harnesses on its own: a usage limit moves it from Claude Code to Grok Build, and back when the limit resets, and each move can ask the person to sign in to every OAuth server again. On pi and Grok Build the servers aren't there at all (their adapters declare `mcp: false`; pi has had its own MCP since 1.x, but reads servers only from its own config files, so the adapter passes `--no-mcp`; Grok's MCP dispatch is one generic `use_tool` call the hook can't see into, so it's blocked). Servers that sign in with a token from the vault are fine: Radar already hands Claude Code the header through `radar mcp-auth <name>` (its `headersHelper`), so the token never sits in a file, an argument or the conversation.

**Where the code was before this step** (what's built now is under "Order within this step"). A service hands out its MCP server in Claude Code's config format: `Service.mcp.server(db)` returns `{type, url, headersHelper}` or a stdio command, and `mcpServers` (`service.ts`) collects them per role into `RunSpec.mcp`. Each harness translates that shape itself. Codex (`common` in `src/harness/codex/index.ts`) drops every server with a `headersHelper`, so Linear and any vault-token server never reach Codex; pi starts with `--no-mcp`; Grok Build declares `mcp: false`. Notion is a preset hard-coded in `custom.ts` (`PRESETS`, and `m.name === "notion"` for its display name).

**The design.** The same broker model as every other credential (decision 1 below): Radar runs the OAuth flow once, holds and refreshes the tokens, and every harness gets the server through Radar. Radar owns the MCP layer: which servers exist, who signs in to them, which roles get them, and what each call may do. A harness is only a way to reach it, so setting a server up once makes it work on every harness Radar runs, and a switch of harness (a usage limit, a cheaper model) changes nothing about it. Nothing is ever signed in or configured inside a harness's own MCP settings. Three pieces, each behind a contract, so a new server, a new service or a new harness is one module and no special case:

1. **Services declare what a server needs, not how a harness gets it.** `Service.mcp.server(db)` returns a harness-neutral `McpServerSpec`: a hosted server `{ url, auth: none | { header, secret, prefix } | { oauth } }`, or a local one `{ command, env: { NAME: secretName } }`. No `headersHelper` strings, no `radar` command lines in a service. Linear, the person's own servers (`custom.ts`) and any later module all speak this.
2. **The OAuth client is part of the services framework,** beside `actions.ts` and `outbox.ts`, not in any one service: `src/services/mcp-oauth.ts`.
   - **Sign-in (`radar mcp login <name>`)**: discovery as the MCP authorization spec has it (the server's 401 `WWW-Authenticate` `resource_metadata`, else `/.well-known/oauth-protected-resource`; then the authorization server's metadata, OAuth or OpenID), dynamic client registration where the server offers it (else `--client-id`, and a client secret asked for and kept in the vault), PKCE, `resource` set to the server's URL, and the browser sign-in through a one-off loopback listener on 127.0.0.1, as Google's sign-in (`src/services/google/auth.ts`) does. The web UI's Services page gets a Sign in button on the same function.
   - **Storage**: in the vault, one secret per value so the redactor masks each on its own: `MCP_<NAME>_REFRESH`, `MCP_<NAME>_ACCESS`, and `MCP_<NAME>_CLIENT_SECRET` when there is one. What isn't secret (client id, token endpoint, scope, when the access token expires) is in the `services` row's settings.
   - **Refresh**: an access token near its expiry is refreshed under a machine-wide lock (an async `withLock` in `src/lib/lock.ts`), re-reading the stored token once the lock is held, so concurrent agents spend the refresh token once. A refused refresh sets the service to `needs_auth`, which already reaches "Needs fixing", `radar doctor` and the lead's briefing; the message says `radar mcp login <name>`.
   - `auth: "oauth"` keeps its config value. Radar holding a sign-in (`MCP_<NAME>_REFRESH` in the vault) decides who signs in; without one, the harness signs in itself as today (migration, below).
3. **Every harness reaches a credentialed hosted server through one local proxy: `radar mcp-proxy <name>`.** It's a stdio MCP server that speaks MCP's streamable HTTP to the hosted one (JSON or SSE replies, `Mcp-Session-Id` kept), adds the header on each request from the vault, refreshes on expiry, and retries once on a 401. The agent sees a stdio server under the service's name, so tool names (`mcp__notion__…`) and the hook's `reads` and access checks don't change. Agents can't run it (the policy rule that refuses `mcp-auth` and `mcp-run` covers it). Using the proxy rather than a header helper or an environment variable is deliberate: those fetch a token once, at connect time, and an OAuth access token expires within a session the lead keeps open for hours.
   - Each harness adapter turns `McpServerSpec` into its own config with shared helpers in `src/harness/mcp.ts` (`claudeServer`, `localLaunch`, `proxyLaunch`, `mapServers`; a separate `adapter.mcpConfig` wasn't needed): Claude Code keeps `headersHelper: radar mcp-auth <name>` for a static vault token and for an OAuth server Radar is signed in to (given to it as a header server); Codex uses the proxy for both, which gives it Linear and every vault-token server it misses today; local servers start through `radar mcp-run` everywhere.
   - pi: its own MCP reads only `~/.pi/agent/mcp.json` or a project's `.pi/mcp.json`, with no per-run flag, so the adapter keeps `--no-mcp` and never touches those files. Instead Radar's pi extension (`defaults/harness/pi/radar-guard.ts`, already loaded on every pi run) starts `radar mcp-proxy` for each server the role gets, asks it for its tools, and registers each as a pi tool named `mcp__<server>__<tool>`, so the hook sees, records and polices every call by name, as on Claude Code. The extension learns which servers to start from the run's environment (`RADAR_MCP`, the names only), never a credential.
   - Grok Build: its MCP calls go through one generic tool the hook can't see into, so it gets no servers until its adapter can register tools by name the way pi's extension does.
   - `supports.mcp` stays the switch: an adapter turns it on once it delivers servers this way.
4. **Presets are data.** Known servers (`notion` now; Datadog, Sentry, Intercom's next) move from `PRESETS` in `custom.ts` to files under `defaults/mcp/<name>.json` (url, auth, display name, doc, `reads`, how to connect), read like the defaults for roles. `radar mcp add <name>` finds one by name, and the display name comes from the file rather than an `if` in code.
5. **`radar mcp`** shows each server's sign-in: who signs in (Radar or the harness), as whom where the server says, when the access token expires, and `radar mcp login <name>` for an OAuth server Radar doesn't hold yet.
6. **Migration.** An `auth: "oauth"` server reaches every harness through the proxy (`McpHosted.auth` `radar`), signed in or not; a harness's own sign-in is never used. Started before `radar mcp login`, the proxy answers the agent with no tools and the command to run, watches for the sign-in, then initializes the server and sends `notifications/tools/list_changed`, so a running session gets the tools (Claude Code, Codex; pi lists tools as it loads, so from its next session). `radar mcp logout <name>` removes Radar's sign-in.

**Each piece can be taken out.** Any one of these can be removed and Radar still works, without that one thing:

- **Without `mcp-oauth.ts`** (no sign-in part registered), an `oauth` server is signed in by the harness, as today. Nothing else imports it: the CLI's `mcp login`/`logout` and the Sign in button are registered by the module, and `mcp-proxy` asks a credential registry (a server name to an async `header()`) that the module fills.
- **Without `mcp-proxy`**, each adapter's `mcpConfig` falls back to what it can do alone: Claude Code's `headersHelper` for a vault token, the harness's own sign-in for OAuth. A server the harness can't reach any other way is left out and named in `harnessNotes`, as Codex's are today.
- **Without a harness's `mcpConfig`**, that harness runs without MCP servers (`supports.mcp: false`), as Grok Build does.
- **Without the presets folder**, `radar mcp add` needs a `--url`, and nothing else changes.
- **Without the whole MCP part of services** (no `mcp` on any service), roles run with no MCP servers, and services' actions and sources keep working.

`test/architecture.test.ts` checks the part it can: nothing outside the services module imports `mcp-oauth.ts` or the proxy (they're reached through their registries), as it already does for each service's folder.

**Order within this step.** (a, built) `McpServerSpec` (`src/harness/mcp.ts`), which services return and each adapter translates with shared helpers (`claudeServer`, `localLaunch`); (b2, built) pi: `defaults/harness/pi/radar-mcp.ts` starts each server over stdio while the extension loads and registers its tools as `mcp__<server>__<tool>`; the adapter names `mcp__<server>__*` in `--tools` (pi applies `--tools` after loading, so tools registered later stay off) and keeps `--no-mcp`. (c, built) `src/services/mcp-oauth.ts`: discovery from the 401's resource metadata, dynamic registration (or `--client-id`), PKCE through a loopback listener, `resource` set, tokens one vault secret each, refresh near expiry and on a 401 under a machine-wide lock; `radar mcp login|logout`; an OAuth server Radar is signed in to is given as a header server. (b, built) `radar mcp-proxy` (`src/services/mcp-proxy.ts`): JSON and SSE replies, the session id and protocol version, one retry on 401 with the header asked again; Codex reaches vault-header servers through it; agents are refused it. Originally: `McpServerSpec` and the adapters' `mcpConfig`, with Linear and the custom servers moved onto it and no change in what any harness gets except Codex gaining vault-token servers through the proxy; (b) `radar mcp-proxy` with vault headers; (b2) pi's extension registering the proxy's tools, which turns on `supports.mcp` for pi; (c) `mcp-oauth.ts`, `radar mcp login`/`logout` and refresh; (d) presets as data; (e) the Sign in button in the web UI. Each lands with its tests: the proxy and sign-in against a fake server (discovery, registration, token, refresh, 401, SSE replies), refresh under concurrency, the hook still refusing the commands, and the contract tests for services and harnesses.

**Still to check.** Which hosted servers allow dynamic client registration (Notion and Datadog first, since they're the ones in use), and whether any insists on an exact redirect port (the loopback port changes on each sign-in, which RFC 8252 allows). The client metadata question under "Still to check" below, for servers that drop dynamic registration. Whether Claude Code re-runs a `headersHelper` on reconnect (it decides whether a vault-token server needs the proxy in Claude Code too).

## Where the wall is

Two things agents keep on purpose, said plainly:

- **`SSH_AUTH_SOCK`** stays in their environment, which effectively lends them your SSH identity. It's needed: with an SSH remote (my-app's is `git@github.com:…`), a worker's own `git fetch` for a rebase, and `radar pr push` and `radar pr create` (which run from the worker's shell, in its environment), all reach GitHub through it. Taking it away would mean routing every networked git command through Radar with the socket kept out of reach. That's possible, but on macOS the agent's socket sits at a findable path anyway, so a same-user agent could still use it: friction without a wall. It stays until sandbox mode makes it a real boundary.
- **`HOME`** stays, so credentials other tools keep on disk (gh's token, git credential helpers, other keychain items) are reachable in principle. The policy engine refuses the known routes by name (`gh auth token`, `git credential fill`, `security find-*-password`, `op read`); a determined agent could find others.

Everything above is enforced by Radar and its policy engine. It makes leaks hard, refuses the obvious routes, detects the rest and tells you. It is not an OS boundary: an agent running as you could, in principle, find a way around a guardrail. Two upgrades make it a real boundary, and the design leaves room for both:

- **Sandbox mode:** run workers in Claude Code's sandbox with `denyRead` on the vault and keychain, and network limited to the gateway and the repo's hosts.
- **Separate-user mode:** the vault and gateway run as a dedicated macOS or Linux user, and workers reach them only over a socket.

## Order of work

The order the work was planned in. Steps 1 to 5 are built (the gateway is the MCP servers each role is given); step 6 onward is next.

1. **Prove the Google round trip first.** It's the step most likely to change the design. The person creates their own Google Cloud "desktop app" OAuth client, since a shared client asking for Drive scopes needs Google's verification. Radar runs the browser sign-in with a loopback redirect to its local server, keeps the refresh token in the vault, and lists one Drive folder's recent Gemini notes. If that's awkward, the framework's `auth` shape changes before anything is built on it.
2. **A lean service framework.** Only what Drive needs:
   - `defineService` and the registry;
   - the `services` table;
   - `radar connect`;
   - health checks in "Needs fixing" and the lead's briefing.

   Grants, subscriptions and the Services page in the web UI wait for the first write (Slack).
3. **Google Drive meeting notes into the meeting pipeline,** straight after the framework: new Gemini notes and transcripts are polled in batches, stored once per content hash, and read by the same extraction pass files use.
4. **Google Calendar:** what's coming and who's in it, with the docs attached to each meeting, so a transcript is matched to its meeting and attendees.
5. **The read-only gateway, then Notion and Linear** as sources.
6. **Slack, with the first writes** (now planned in detail, with Intercom and the customer loop, in [inbound.md](inbound.md)). That brings the rest of the framework:
   - grants and approvals;
   - subscriptions;
   - the Services page;
   - the manifest template and connect.

   Then: DM the person on asks, PRs ready, escalations and commitments coming due; the Home tab mirroring the inbox.
7. **A GitHub module** wrapping the PR follower; `prPowers` becomes its grants.
8. **Hosted-MCP proxying** (Datadog, Sentry, Intercom, HubSpot), and the subscriptions editor in the UI. Radar holding MCP sign-ins (section 9) comes first, out of order, because harness switching made it a known issue.
9. Later:
   - Slack inbound, answering asks from Slack. This needs a Socket Mode listener in its own Herdr tab, which keeps the no-daemons rule.
   - Gmail, read-only, if commitments made over email turn out to matter.
   - Sandbox mode.

## Decisions (from Radar's review)

1. **Radar holds OAuth tokens** for hosted MCP servers, through the gateway: pi support and usage visibility are worth the extra build.
2. **The vault is the keychain, read through `/usr/bin/security`,** falling back to the 0600 file. The keychain grants access per app; reading through the stable system binary means a Node upgrade (a new binary under nvm) doesn't trigger a prompt. To verify on a real machine in step 1.
3. **Write actions:** "ask first" for anything other people see, "auto" for DMs to the person, and one rule above both: **anything that would appear as the person is always "ask first".**
4. **Slack starts with a bot token only.** Radar speaks as itself. A user token comes later, limited to reading channels the bot isn't in.
5. **Inputs before outputs:** Google Calendar and Drive transcripts, then Notion and Linear, before Slack. Google is where nearly all meeting notes live, so Drive is the first real source.
6. **Meetings are never "only while the person is here".** That setting exists per source (Intercom uses it for privacy), but a meeting source that only works attended stops the moment nobody is there.

## Still to check

- **OAuth client registration.** The MCP spec's preferred client metadata documents need a public HTTPS URL serving Radar's client metadata; a localhost-only Radar can't serve one. A static page for the project (GitHub Pages) would do. Check before the hosted-MCP step.
- **Google:** now step 1 of the order of work, not a check for later. Still open: whether a Workspace admin policy blocks a personal desktop client from Drive scopes in the person's domain, and which Drive folder Gemini writes notes to.
