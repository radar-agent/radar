# Plan: every piece can be taken out

Status: the rule is written (`docs/ARCHITECTURE.md`, "Core and modules"; `AGENTS.md`), and steps 1 to 3 are built: the contract (`src/lib/modules.ts`), the list (`src/cli/modules.ts`), the architecture rules, `pnpm check:removable`, the extension points for what the lead is told and allowed and for commands, routes, the inbox and the conductor's loop, and five modules on the list: invariants, services, ingest, evals and tools. Step 4 has its first seam (`ROUTE_ADVISORS`) and step 7 its first piece (`MODULE_SCHEMA`). Elsewhere the code doesn't follow the rule yet, in the places below. This plan is the audit of where it doesn't (2026-12-09), the contract that fixes it, and the order of the refactors.

The rule, in one line: take out any one module, its folder and the line that registers it, and Radar still builds, starts and works, without that one thing.

## Where the code was (the audit, 2026-12-09)

The findings below are as the audit found them; "Order of the refactors" says which are fixed. Three registries already worked this way, and are the pattern: harness adapters (`src/harness/registry.ts`), git hosts (`src/forge/registry.ts`) and services (`src/services/index.ts`; the services module now adds their commands through `MODULE_COMMANDS` and its briefing through `BRIEFING`). Everything else is wired by hand: a feature is imported and called inline by the code that uses it, and adding or removing one means editing core.

Counting value imports between folders: `harness` is imported by 21 other folders, `tasks` and `pool` by 15, `prs` and `roles` by 10, `services`, `forge` and `machines` by 8. Some of that is real dependency on core; the findings below are the part that isn't.

### Findings, biggest first

1. **Central lists every feature edits.** Each is one file that imports every feature and lists it by hand:
   - `src/context/situation.ts`: the lead's briefing. 36 imports, about 12 sections written inline (workers and machines, inbox and asks, PRs, meetings and commitments, models, roles, repos, workstreams, services), and `setupProblems` checking about 8 features.
   - `src/data/queries/wake.ts` `LEAD_NEWS_KINDS` and `src/lead/wake.ts`: 42 news kinds across about 12 features, turned into text in one if/else chain. `service_news` is already generic, the model to copy.
   - `src/ui/server.ts`: 56 imports and one chain of about 60 routes; `packages/web/src/App.tsx` and `Sidebar.tsx` list 20 pages.
   - `src/resources/registry.ts`: `ticket`, `repo`, `slot`, `pr`, `machine` and `stream` defined inline, `RESOURCES` listing 20, and the `config` resource describing every key a third time.
   - `src/inbox/inbox.ts`: a closed `Kind` union (ask, review, parked, outbox, rule, flag, machine), and `allItems` gathering each inline.
   - `src/invariants/invariants.ts`: 31 invariants for PRs, holds, the pool, streams, Herdr panes and asks in one list.
   - `src/cli/commands/index.ts`: 212 imports and `COMMANDS`, a few lines per feature.
   - Config: one flat `Config` of about 110 keys (`src/lib/config.ts`), its defaults, its validation, and 69 entries in `src/settings/catalog.ts`; a setting is written in four places.
2. **The worker's run has features in its body.** `src/conductor/worker.ts` calls the review gate inline (`:300`, branching on it `:315-350`); small-model handling (`small.ts`) runs through run start, route choice, checks and escalation (about 15 call sites in `conductor.ts`, `worker.ts`, `worker-api.ts`); PR opening, media and drafts sit in `worker.ts`, `handback.ts`, `hub.ts` and `node.ts` (about 20 call sites); the usage ledger is called during the run (`LiveTracker`, `recordContext`). Deleting `src/review/` stops a run from finishing. About 350–400 lines entangled, mostly `worker.ts` and `conductor.ts`.
3. **The conductor's tick and its start are hand-assembled.** `src/conductor/start.ts` builds Herdr, the forge, `PrWatcher`, `LeadWaker`, services and start hooks by hand. `tick()` and `runConductor` call invariants, ingest, the clock, asks, drive, the Docker budget and streams inline, each with a direct import. `prWatcher`, `waker` and `services` are already optional fields of `ConductorCtx`: half a seam.
4. **Machines run the wrong way.** The node imports the conductor's `worker.ts` and `worker-api.ts`, and the conductor calls machine placement, health and assignment in about 20 places.
5. **What agents may do names features in core.** `src/policy/policy.ts` has about 20 rules naming feature commands (`mcp-auth|run`, `registry`, `mcp add`, `forges`, `connect`, `outbox send`, `eval ack`, PR shepherding, `machines`) and about 170 lines of `gh` read rules for the PR feature. `src/hook/hook.ts` imports services (the MCP read-only check) and stance (`classify`). `defaults/prompts/operating.md` lists 12 features' commands in "Your controls, at a glance"; `defaults/roles/lead.md` lists 11 skills.
6. **Herdr is the only terminal host, imported directly** by `start.ts`, `node.ts`, `lead/sessions.ts`, `onboarding` and `cli/commands/stop.ts`, though `Launcher` and `LeadIO` exist as contracts.
7. **Adapters leak out of their folders.**
   - Harness: `src/harness/offers.ts` is mostly pi's code (`PI_PROVIDERS`, `discoverPi`, `setPiOpenRouterPrivate`), imported by Codex, the UI and the CLI; `models-view.ts`, `index.ts` (the auto order), `routes.ts`, `invariants/invariants.ts` and `cli/commands/hook.ts` branch on `"pi"` or `"claude"`. Harnesses are flat files, not folders (only `grok/` is a folder).
   - Git hosts: `FORGE_KINDS` is a closed list in `src/lib/config-sections.ts`; GitHub's read token (`forge/github/read-token.ts`) is imported by the worker API, the lead, `cli/main.ts` and doctor; `Config.agentGithubToken` is GitHub's.
   - Services: `Service.mcp.server()` returns Claude Code's config shape, which Codex reverse-engineers; Notion is hard-coded in `custom.ts`; the `mcp` commands import `custom.ts` past the registry (`docs/plans/services.md` section 9 fixes these three).
8. **The database is one numbered list.** `src/data/schema.ts` `MIGRATIONS` is 53 steps applied by position (`PRAGMA user_version`), now frozen (new ones are named files), so no feature's migration among them can ever be removed. Features add columns to core tables (`tickets`, `repos`, `slots`).
9. **Features call each other where they should observe.** `learn` is called from the outbox, `tasks/finish.ts`, the inbox and the review gate; `voices` from `learn`; `usage` from `harness` (a lower layer than it should be reachable from); `styles` from `render`; `ingest` from `services/pipelines.ts`.
10. **Nothing can be filled from outside `src/`.** Every registry is an array literal filled by imports; the forge registry is frozen; the contract types aren't exported; pi's guard is loaded from a fixed path.

## The contract

**A module** is a folder with one entry, `src/<module>/module.ts`, exporting a `Module`: its id, what it needs (`needs: ["prs"]`, optional ones marked), and what it contributes. It contributes only through extension points; nothing outside its folder imports it.

**Extension points**, each a typed list in the layer of the code that reads it:

| Extension point | Read by | Replaces |
|---|---|---|
| `tables` (migrations, per module) | `src/data/` | `MIGRATIONS` |
| `config` (a TypeBox section, its defaults, its settings and group) | config, the settings catalog, the `config` resource | the flat `Config`, `DEFAULT_CONFIG`, `validate`, `SETTINGS` |
| `resources` | `src/resources/` | `RESOURCES` and the inline definitions |
| `briefing` (a section and its problems) | `src/context/situation.ts` | the inline sections and `setupProblems` |
| `news` (kinds and how each reads) | `src/lead/wake.ts` (`NEWS`) | `LEAD_NEWS_KINDS` and the if/else chain |
| `policy` (rules for its own commands and config keys) | `src/policy/` | feature rules in `policy.ts` |
| `toolGuards`, `promptHooks` | `src/hook/hook.ts` | the services and stance special cases |
| `glance` (its line in "Your controls, at a glance"), `skills` | the lead's prompt | the hand-kept list in `operating.md` and `lead.md` |
| `inbox` (sources: kind, label, items, context, actions) | `src/inbox/` | the closed `Kind` and `allItems` |
| `invariants` | `src/invariants/` | `INVARIANTS` |
| `tick` (phases: name, every, run, on start) | the conductor | the inline calls in `tick()`, `runConductor` and `start.ts` |
| `handback` (stages in order: pass, back to the worker, or escalate) | the worker's run | the gate, plan check and publish written into `worker.ts` |
| `run` (lifecycle: before start, on usage, on context, on exit) | the worker's run | the ledger, small models and stuck detection inline |
| `placer` | the conductor | machine placement inline; local-only is the default |
| `host` (a terminal host: launcher, lead IO, running, stop) | the conductor, the lead, the node | Herdr imported directly |
| `events` (subscribers to recorded events) | `event()` | learn, voices and usage called by other features |
| `commands` | the CLI | `COMMANDS` |
| `routes`, `pages` | `src/ui/`, `packages/web` | the route chain, `App.tsx`, `Sidebar.tsx` |
| `adapters` (harnesses, git hosts, services, MCP presets) | their registries | as now, opened up below |

**Layers stay.** A module's folder holds files at several layers: its records and logic where they belong by what they import, and three files placed by name in the top layer, `module.ts` (its entry), `cli.ts` (its commands) and `web.ts` (its routes and what it adds to pages). Only those three may import `src/cli/` or `src/ui/`. Each extension point's list sits in the layer that reads it.

**One composition root** lists the modules (`src/cli/modules.ts`), and registers each one's contributions before anything reads a registry. It's the only place a module is named: removing a module is its folder and its line there. The same `register` is how a module from a package will plug in later.

**A module that needs another** asks for it at start (`needs`); a required one that's missing makes Radar say so and skip the dependent module, never fail to start. Modules don't import each other: shared types sit in core or in a contract the other module publishes.

## How the rule stays true

New rules in `test/architecture.test.ts`:

- Nothing outside a module's folder imports from it, but the composition root (as it already checks for each service's folder).
- No string literal naming a harness, git host or service outside its folder (a list kept by the test, read from the registries).
- **The removal test**: for each module, build the composition without it and typecheck and run the smoke tests. In CI, one module at a time; locally, `pnpm check:removable <module>`.

## Order of the refactors

Small, each one shippable, each leaving the code closer to the rule. Every step has its tests, and none changes what the person sees unless it says so.

1. **Foundations** (built). The `Module` type and extension points (`src/lib/modules.ts`), the list of modules (`src/cli/modules.ts`, the composition root), `module.ts` placed in the top layer by name, the rules that only the list imports a module and nothing imports into a listed module's folder, `radar doctor` naming a module it couldn't load, and `pnpm check:removable`. The rules apply to listed modules only, so today's offenders don't need an allowlist: each joins the rules when it moves onto the list.
2. **A pilot module: invariants** (named evals in the audit). Built. `src/invariants/module.ts` fills the first extension points, each declared where it's read:
   - `CONDUCTOR_JOBS` (`src/conductor/jobs.ts`): work on each pass of the loop, each at its own pace; one that throws is logged and the loop goes on (the hourly invariant check).
   - `NEWS` (`src/lead/wake.ts`): a kind of event and the line the lead reads; `leadNewsKinds()` is core's kinds plus these (`invariant_broken`).
   - `MODULE_COMMANDS` (`src/cli/command.ts`): commands, placed at the end of their `group`'s section of `radar help`; `commands()` is core's plus these (`radar eval invariants`, `radar eval ack`).
   - `UI_ROUTES` (`src/ui/routes.ts`): web routes, checked after the server's own (`POST /api/invariants/ack`).
   - `HOME_BROKEN` (`src/ui/home.ts`): items on Home's broken list (broken invariants not acknowledged).
   - `BASH_RULES` (`src/policy/policy.ts`): shell commands agents may not run, checked after core's (`radar eval ack`).

   `test/invariants.test.ts` checks each with the module loaded and that none is left with it taken out; `pnpm check:removable` checks the rest builds and starts. The folder is `src/invariants/`, leaving "evals" for the module that measures and improves Radar's agents (`docs/plans/evals.md`). Two pieces stay outside the folder until their steps: the Acknowledge button on Home's page (`packages/web`, step 5) and the queries and events it reads (`src/data/queries/invariants.ts`, step 7). `isPerson` moved to `src/lib/actor.ts`, shared by everything only the person may do.
3. **What the lead is told and allowed:** built, with services as the second module (`src/services/module.ts`). New points, each beside its reader:
   - `BRIEFING` and `SETUP_PROBLEMS` (`src/context/briefing.ts`): sections of the lead's briefing and lines for its "Needs fixing".
   - `GLANCE` and `OPERATING` (same file): a line of "Your controls, at a glance" and paragraphs of the operating manual, where `{{glance}}` and `{{modules}}` stand in `defaults/prompts/operating.md`.
   - `TOOL_GUARDS` (`src/hook/guards.ts`): checks on every tool call after the policy allows it, and observers of the calls that go ahead (the read-only MCP check, recording `service_call`).
   - `MCP_SOURCES` (`src/harness/mcp.ts`): MCP servers by role, read when the attended lead or a local worker starts.
   - `INBOX_SOURCES` (`src/inbox/inbox.ts`): kinds of inbox item with their heading, items and context; `Kind` is open to them, and Home ranks them after asks.
   - `HELP_SECTIONS` (`src/cli/help.ts`): a module's section of `radar help`.
   - `UI_ROUTES` routes take a path pattern and PATCH.

   Services' commands moved to `src/services/cli/` (a module's `cli/` folder sits in the top layer like its `cli.ts`), its routes to `web.ts`, the outbox's inbox items to `inbox.ts`, and its news, polling, permission rules and manual paragraph into `module.ts`. Ingest now owns the `Inbound` message type it takes, so it no longer imports services. `test/services-module.test.ts` checks it loaded and taken out.

   Ingest followed as the third module (`src/ingest/module.ts`): the meeting and inbound pipelines through `PIPELINES` (a core contract in `src/pipelines/`, so services and ingest don't import each other), its tab as a conductor job, `radar ingest`, the file drop route, its briefing line and help section. `test/ingest-module.test.ts`.

   Evals came fourth (`src/evals/module.ts`, `docs/plans/evals.md`): `radar eval scorecard` and `radar improve`, its experiments through `ROUTE_ADVISORS` (step 4), its own tables through `MODULE_SCHEMA` (step 7), its own invariants through `INVARIANT_RULES` (`src/audit/invariant.ts`), and an hourly conductor job. Tools came fifth (`src/tools/module.ts`, `docs/plans/tools.md`): `radar tools serve` given to agents through `MCP_SOURCES`, and `CALL_AS` (`src/policy/policy.ts`), so a tool call is judged as the command it runs. A module that opens a tab of its own names it in `JOB_TABS` (`src/herdr/session.ts`), as ingest does.

   PRs, memory, streams and machines move the same way, each whole, once step 4 has given the worker's run and the conductor their seams: a feature can only register through points once it's a listed module, and today those are wired into the run.
4. **The conductor:** route advisors are built (`ROUTE_ADVISORS`, read by `routeForTicket`; `test/route-advisors.test.ts`), the seam the evals module's experiments and applied winners use. Still to do: `tick` phases (`start.ts` and the inline calls, including the PR follower's `retryPrOpenings`, the lead's `remindLead` and the pool's `sweepLeftovers`, which move with their features), then `handback` stages (review, the plan check, publish), then `run` lifecycle (usage, small models, stuck detection), then `placer` (machines, with the node no longer importing the conductor's worker), then `host` (Herdr).
5. **Interfaces:** `commands`, `routes` and `pages`, `inbox` sources, `resources`.
6. **Config sections:** each module's settings as its own section. This renames keys (`prPollMs` becomes `prs.pollMs`): a one-time rewrite of `config.json` on load, old names still read for one release, and `docs/site` regenerated from code.
7. **Per-module migrations:** started: `MODULE_SCHEMA` runs a module's own migrations after core's and records each module's version in `module_migrations`; a module's tables and queries live in its own `data/` folder (the evals module is the first). Named migrations are built: the positional lists (core's 53 steps and each module's) are frozen as the baseline, and every new migration is a file of its own (`src/data/migrations/`, a module's `data/migrations/`), run once by name and recorded in `schema_migrations`, so migrations from different pull requests merge in any order. Still to do: each module's migrations run in `needs` order; only core tables are foreign-key targets; a module's fields on a core table go in a side table it owns (`ticket_pr`), not in `ALTER TABLE tickets`; a removed module's tables stay, unread.
8. **Adapters cleaned up:** a folder per harness, pi's code out of `offers.ts` into `harness/pi/`, the auto order and defaults from adapter fields; git host kinds from the registry, GitHub's read token through adapter hooks; MCP servers in a neutral shape, held and signed in to by Radar and given to every harness through `radar mcp-proxy` (pi's through its extension), and presets as data (`docs/plans/services.md` section 9, which can go ahead now in parallel).
9. **Events:** subscribers for learn, voices and usage, replacing direct calls.
10. **Modules from packages:** the contracts exported from one public entry with a version, `register` reachable from a package named in config, adapters shipping their own assets, and the contract tests (`test/*-contract.test.ts`) exported as conformance kits.

## Decisions for the person

- **What is core.** Proposed: config and the home, the data layer and event log, tickets and runs, the checkout pool, the conductor's loop, the hook and the policy engine, and the registries. Memory and workstreams are each used by about 16–20 modules; the proposal keeps them out of core, reached through their contracts, but they could be core instead.
- **Config keys renamed by module** (step 6), a change to `config.json` every user sees once.
- **The web UI's pages as modules** (`packages/web`): in scope from step 5, or kept as one app reading the routes it's given.

## Still to check

- The removal test's cost: a typecheck per module in CI may want to run in parallel, or only for modules a change touches.
- Whether a module split across layers (step 1) reads well in practice, on the pilot, before every module moves.
