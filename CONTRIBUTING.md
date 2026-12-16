# Contributing to Radar

Thanks for helping. Bug reports, ideas, docs and code are all welcome.

## The one rule

**Understand what you submit.** Using AI to write code is fine (Radar is built that way), but you should be able to explain every line, and the tests should show it works. Pull requests with long generated descriptions, or code nobody can explain, will be closed with a note saying why.

## What we'd most like help with

1. **Bugs**, especially anything that creates, copies or deletes files it shouldn't. Disk safety is the founding promise.
2. **The pi harness on real workloads**: run it, report what breaks.
3. **Linux support**: testing, and fixes for the macOS-only touches.
4. **Ways past the policy engine**: please report these privately ([SECURITY.md](SECURITY.md)).
5. **Roles, skills and styles** that would be useful to many people.
6. **The web UI** ([roadmap](docs/ROADMAP.md)). Open an issue to agree the design first.

For anything bigger than a bug fix, open an issue first so we can agree the approach before you spend time on it.

## Set up

```sh
git clone https://github.com/radar-agent/radar && cd radar
pnpm install       # the core has one runtime dependency (TypeBox, for the database contracts); the web UI package brings React, Tailwind and Vite
pnpm check         # lint + typecheck + tests + the docs snippet check + the removable-modules check (a few minutes)
pnpm add -g link:$PWD   # optional: a global `radar` that runs your checkout live (needs `pnpm setup` once)
RADAR_HOME=/tmp/radar-dev node bin/radar.js init   # a scratch home, away from your real ~/.radar
pnpm build:web     # once, so `radar ui` has a page to serve
```

Radar runs its TypeScript directly on Node 26, so there's no build step while developing. `pnpm build` emits `dist/` for publishing (it runs automatically on pack). The repo is a pnpm workspace; the web UI is `packages/web` (React, shadcn/ui, Tailwind v4), built into `ui/`. Working on it: `RADAR_UI_TOKEN=dev radar ui` in one terminal, `RADAR_UI_TOKEN=dev pnpm dev:web` in another, for live reload ([packages/web/README.md](packages/web/README.md)).

## Find your way around

Radar is a small core plus modules that can each be taken out ([docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), "Core and modules"). The core runs work; a module adds a feature through the core's extension points, and nothing outside its folder imports it.

**The core:**

| Path | What's there |
|---|---|
| `src/lib/` | The home, config, logging, time, running a process, and the module contract (`modules.ts`: `Module` and `point()`) |
| `src/cli/` | The command line: `main.ts` parses and dispatches, `commands/` holds one file per core command at the path its name spells (`radar pr list` is `commands/pr/list.ts`), listed in `commands/index.ts`, `help.ts` lays out `radar help`, and `modules.ts` is the list of modules, one line each. Thin: each command calls into the code below it. |
| `src/data/` | The data layer: the connection, migrations (`schema.ts`), `tx` and `event()` (`db.ts`), one adapter per table (`tables/`) and the queries that span tables or serve one view (`queries/`). The only place SQL is written. |
| `src/tasks/` | Tickets, relations, claims and leases; handing a claimed ticket back (`finish.ts`); news about streams with nothing going (`drive.ts`) |
| `src/pool/` | The checkout pool and repos (the disk-safety core) |
| `src/conductor/` | The queue loop, the worker that runs in each tab, and talking to a running worker (`tell.ts`) |
| `src/machines/` | Where workers run: this machine today, its switch, worker cap and labels; worker machines' join codes and tokens (`trust.ts`) |
| `src/harness/` | The four layers ([docs/MODELS.md](docs/MODELS.md)): the harness adapters (Claude Code, pi, Codex, Grok Build, listed in `registry.ts`) and the kit they share (`kit.ts`), configurations and role lists (`routes.ts`), what may be used and spending caps (`catalog.ts`), discovery (`offers.ts`) |
| `src/prs/` | The PR follower: rounds, step-backs, the shepherd switch, opening PRs; forge-neutral |
| `src/forge/` | The git hosts: one adapter per forge (`github/`, `gitea/`, `gitlab/`, listed in `registry.ts`), and the router in front of them ([src/forge/README.md](src/forge/README.md)) |
| `src/review/` | The review gate |
| `src/audit/` | What an invariant is (`invariant.ts`), and `INVARIANT_RULES`, the point modules add theirs to |
| `src/policy/` | The policy engine (`policy.ts`) and how it reads a shell command (`shell.ts`) |
| `src/hook/` | The `radar hook` entry point every harness calls: the policy engine's decision, stance hints, mid-run messages and the lead's news |
| `src/context/` | The context compiler: an agent's starting prompt, built by code within a budget |
| `src/memory/` | Notes, beliefs, rules, journal, sources, search |
| `src/learn/` | Edits and the sleep pass |
| `src/stance/` | The intent classifier, the reviewer and the sycophancy eval |
| `src/voices/`, `src/styles/`, `src/render/` | Voices, drafts, design tokens, document and deck rendering |
| `src/resources/` | The registry that gives every record create, read, patch and delete |
| `src/ui/server.ts`, `packages/web/` | The web UI's API and server; the React app it serves |

**The modules** (each a folder with `module.ts`, its commands in `cli.ts`, its routes in `web.ts`, its tables in `data/`):

| Path | What's there |
|---|---|
| `src/invariants/` | Radar checking its own processes against its invariants hourly (`invariants.ts`), the person's acknowledgements, `radar eval invariants` and `radar eval ack` |
| `src/services/` | Connected services, one folder each (`google/`, `slack/`, `intercom/`, `linear/`, listed in `index.ts`), the person's MCP servers, Radar's MCP sign-ins (`mcp-oauth.ts`) and relay (`mcp-proxy.ts`), the outbox ([src/services/README.md](src/services/README.md)) |
| `src/ingest/` | Meetings and messages in: what they promise, decide and teach |
| `src/evals/` | `radar eval scorecard`, `radar improve`, and A/B tests of configurations on real work, with their own tables and invariants |
| `src/tools/` | `radar tools serve`: Radar's most-used commands as typed MCP tools for agents |

**Everywhere else:**

| Path | What's there |
|---|---|
| `defaults/` | Shipped prompts, roles, skills and styles. Users override them in `~/.radar`. |
| `test/` | `node:test` suites; real git repos in temp dirs, and fake harnesses for anything model-driven |

The folders form five layers, lowest first: `lib`, `data`, the domain (records, their rules and what's built from them), orchestration (`conductor`, `lead`, `node`, `hook`: the processes that drive agents) and the interfaces (`cli`, `ui`). Code imports only its own layer or lower, with no import cycles; `test/architecture.test.ts` holds the list (`LAYERS`) and checks both. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) ("Layers") explains how the pieces fit.

## Common changes

- **A feature.** Build it as a module unless Radar can't run without it: a folder `src/<id>/` with a `module.ts` whose `register()` adds to the core's extension points (its commands, routes, briefing section, news, policy rules, conductor jobs, tables, invariants), and one line in `src/cli/modules.ts`. Copy `src/invariants/module.ts`; `src/services/module.ts` is the full example. When the core has no point where you need one, add a `point()` beside the core code that reads it, rather than importing your module there. `pnpm check:removable` must pass. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) ("Writing a module") has the steps and the rules.
- **A role.** Add `defaults/roles/<name>.md`: frontmatter for `tools`, `tier`, `domains`, `skills`, `read_only` and `budget`, then a short prompt (under 300 tokens). The test in `test/voices.test.ts` keeps role prompts small.
- **A skill.** Add `defaults/skills/<name>/SKILL.md` in the [Agent Skills](https://agentskills.io) format, and list it in the `skills` of the roles that should see it. Only its name and description load at the start; the body is read when it applies.
- **A harness.** Write one adapter (`HarnessAdapter` in `src/harness/harness.ts`) in a folder of its own, `src/harness/<name>/`, and list it in `ADAPTERS` (`src/harness/registry.ts`). `src/harness/grok/index.ts` is the one to copy: most of it is description, because the shared parts are in the kit (`src/harness/kit.ts`). The adapter must:
  - take the model, connection and effort it's given;
  - send every tool call through `radar hook pre-tool --harness <name>`, so the policy engine decides;
  - deliver mid-run messages, and the lead's news as its turn ends;
  - report a failed model call as a failure.

  Nothing else may branch on a harness's name. [docs/MODELS.md](docs/MODELS.md) ("Adding a harness") has the full checklist.
- **A model provider for pi.** Add it to `PI_PROVIDERS` in `src/harness/offers.ts` (pi's id, a name, its key's environment variable). Everything else (the Models page, holds, caps) follows.
- **A table or a column.** Every schema change is a migration in a file of its own, so pull requests that each add one never conflict and merge in any order: a core table or column is `src/data/migrations/<YYYYMMDD>-<slug>.ts` exporting its SQL (`src/data/migrations/README.md` has the rules), and a module's goes in its own `src/<module>/data/migrations/`, which its `module.ts` gives to `MODULE_SCHEMA`, with its adapter in its own `data/` folder (`src/evals/data/` is the example). Nothing lists the files. A migration must not depend on another one that hasn't merged, and is never edited once it has. The positional lists (`MIGRATIONS` in `src/data/schema.ts`, and each module's) are frozen: `test/named-migrations.test.ts` fails if one grows or changes. A new table gets its adapter, `src/data/tables/<table>.ts` (the table's name, `_` as `-`): a TypeBox row schema naming every column (`Nullable(...)` where it may be NULL; a JSON column typed as what it holds and listed in `json`; a column of prose a person reads listed in `prose`), the `Insert` and `Patch` types derived from it, and `defineTable` for its CRUD. Copy a small one, such as `tables/trunks.ts`. A new column goes into its table's row schema. `test/data-contract.test.ts` fails until the schema and the table agree.
- **A query.** A statement on one table that the generic CRUD can't express (a conditional update, an upsert, a counter) is a named function at the end of that table's module. One that joins tables or is shaped for one view (a page, a report, an invariant) goes in `src/data/queries/<service>.ts`, with a TypeBox schema for the rows it returns. Run every statement through `stmt(db, sql)`, which prepares it once per database handle. Keep business rules out: the service decides what to write and which event to record, and wraps several writes in one `tx`.
- **A record type.** Add a resource to the registry (`src/resources/`) with its fields and their access (`rw`, `create`, `ro`). The CLI and the web API pick it up from there.
- **A policy rule.** A rule about a module's own commands goes in its `module.ts` (`BASH_RULES`, `TOOL_GUARDS`); a core rule goes in `src/policy/policy.ts` (or, for how a shell command is read, `src/policy/shell.ts`) with a test showing what's blocked and what isn't, every other spelling of it included (`test/stance-policy.test.ts`, `test/policy-hardening.test.ts`). Everyday commands next to it must still run.

## Ground rules

- **Code before tokens.** If a step doesn't need judgment, write it as code, not a prompt.
- **Disk is a hard constraint.** Anything that creates files must be bounded (by the pool, a budget or rotation), and repeated failures mustn't multiply it. A change to the pool or the conductor needs a test proving that.
- **One runtime dependency: TypeBox**, for the database contracts (`src/data/`): one small, dependency-free MIT package that gives each table a schema TypeScript reads as a type and a test can hold to the live table, which hand-written types can't. Anything more needs a strong reason, said in the pull request.
- **Every piece can be taken out.** The core never imports a module, modules never import each other, and nothing branches on a module's name; `test/architecture.test.ts` and `pnpm check:removable` check it.
- **Layers, no cycles.** Import only from your own layer or below ("Find your way around"). When you need something from above, move the shared piece down, split the module along its seam, or have the caller pass the piece in; a dynamic import doesn't get around the test, and a new folder goes into `LAYERS`.
- **SQL lives in `src/data/` and in a module's own `data/`, nowhere else.** Everything else calls the table adapters and queries; `test/architecture.test.ts` fails on SQL anywhere else in `src/`. See "Data layer" in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
- **Time is Temporal.** Use `src/lib/time.ts` (`nowMs`, `parseWhen`, `local`, `iso`, `durationMs`); the database stores epoch milliseconds. A test keeps `Date` out of `src/`.
- **Validate every boundary**: config, CLI input, harness replies. Fail loudly, and say what to do next.
- **Don't hard-wrap Markdown.** One paragraph, list item or blockquote per line; the reader's screen wraps it.
- **Formatting and lint** are [Biome](https://biomejs.dev) (`biome.jsonc`): `pnpm format` formats everything and applies the safe fixes, `pnpm lint` checks without changing anything. Markdown is left as written. Install Biome's editor extension to format on save. A rule is switched off only in `biome.jsonc`, with the reason beside it; a single exception is a `// biome-ignore <rule>: <reason>` on the line.
- **Log what you do**: `log.info("area.event", "a sentence a person can read", { task, repo, slot, ms })`.
- **Test through real interfaces**: real git in temp dirs, a fake harness for model calls. No mocking internals.
- **Commits** follow [Conventional Commits](https://www.conventionalcommits.org/) (`feat(pool): …`, `fix(policy): …`), with no AI attribution trailers.

## Pull requests

- `pnpm check` passes. CI runs the same on every pull request, and the `gate` check must pass before it can merge.
- New behaviour has a test.
- User-visible changes update the docs and add a file to [changes/](changes/README.md) for the changelog (never `CHANGELOG.md` itself, so pull requests don't conflict). The pages at [radar-agent.dev](https://radar-agent.dev) are in `docs/site/`; the command and config reference are generated from the code, and `node scripts/docs/check-snippets.ts` checks every command and setting the pages use. `node scripts/release.ts` folds those files into `CHANGELOG.md`, and changes are released from it by the release workflow, so write the entry for the person reading it.
- Keep it focused: one change per pull request.

By contributing, you agree your work is licensed under the project's [Apache License 2.0](LICENSE), including its patent grant (section 3), as section 5 of the license says. There's no CLA.

## Code of conduct

Be kind, and criticise ideas, not people. See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
