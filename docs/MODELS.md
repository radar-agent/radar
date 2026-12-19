# Models: harnesses, connections, models and effort

How Radar decides what an agent runs on: the four layers, how the person controls which of them may be used, how the lead chooses among those for each kind of work, and how the conductor, the worker and every other agent run turn that into a process. Read this before changing anything in `src/harness/`, the conductor's start loop, or the Models page.

## The four layers

Every agent run (a worker on a ticket, a reviewer in the gate, the lead's conversation) runs on a **configuration**: four layers, written `harness/connection/model@effort`.

| Layer | What it is | Examples | Kept in |
|---|---|---|---|
| **Harness** | The agent runtime Radar starts as a process | `claude` (Claude Code), `pi`, `codex` (Codex), `grok` (Grok Build) | one adapter each, listed in `src/harness/registry.ts` |
| **Connection** | How that harness reaches models, and who pays. Also the unit a usage limit or a spending cap applies to | `claude/subscription`, `claude/api`, `pi/openrouter`, `pi/openai`, `pi/ollama` (a server the person runs), `codex/subscription` (a ChatGPT plan), `codex/api`, `codex/openrouter` | discovered by each adapter |
| **Model** | The model itself | `opus`, `fable`; `deepseek/deepseek-v4-pro` on OpenRouter; `qwen3-coder:30b` on a server | discovered, plus ids the person adds |
| **Effort** | How hard the model thinks | Claude Code: `low`…`max` (`--effort`); pi: the levels each model maps (`--thinking`), from `off` to `max`; Codex: `low`…`max` per model (`model_reasoning_effort`) | per model |

Examples: `claude/subscription/opus@high`, `pi/openrouter/deepseek/deepseek-v4-pro`, `pi/ollama/qwen3-coder:30b@off`. The effort is optional: without one, a run uses the ticket's effort (`src/tasks/risk.ts`), moved to the nearest level the model has and the person left on. `claude` or `pi` alone means that harness's own default model. Older forms still parse: `claude:opus` is `claude/subscription/opus`, and `pi:openrouter/x/y` is `pi/openrouter/x/y`.

The code's names, in `src/harness/routes.ts`:

| Name | Meaning |
|---|---|
| `Route` | a parsed configuration `{harness, connection, model, effort}` (the code calls a configuration a route) |
| `routeText(r)` | its canonical string |
| `accountOf(r)` | its connection key, `harness/connection`: what holds and caps apply to |
| `modelKey(r)` | `harness/connection/model` without the effort: what model switches and scorecards are keyed by |
| `harnessModel(r)` | what the harness is told, by its adapter's `modelArg`: Claude Code and Codex take the model; pi takes `openrouter/deepseek/…` (provider/model) |

## Who controls what

| Who | Decides | How |
|---|---|---|
| **The person** | Which harnesses, connections, models and effort levels **may** be used; what each connection may spend; API keys and servers | the Models page ("What Radar may use"), `radar models enable\|disable\|reset\|pick\|add\|budget\|note\|key\|server` |
| **The person or the lead** | Which configuration each role runs on, best first; a ticket's own configuration | the Models page ("Who runs what"), `radar models route <role> …`, `radar new … --model`, `radar patch ticket <id> --model` |
| **Radar** | Which configuration actually runs now: the first in the list that's switched on, installed, and not held or capped | the conductor, `runRole`, the lead's launcher |

The policy engine enforces the split (`src/policy/policy.ts`): the commands that change switches, caps, keys and servers are refused to every agent, the lead included. The lead may set routes, a ticket's `--model`, and send messages to workers. It can choose only among what the person switched on; it can never switch anything on.

## Settings (config.json)

Two settings, both validated when config loads (`src/lib/config.ts`):

```jsonc
{
  // Which configuration each role runs on, best first; "*" is every role not named. Empty: the older
  // `harness` + `models` settings decide, as before routes existed.
  "routes": {
    "*":        ["claude/subscription/opus", "pi/openrouter/deepseek/deepseek-v4-pro"],
    "verifier": ["claude/subscription/haiku"],
    "lead":     ["claude/subscription/opus@high", "claude/api/opus", "pi/openrouter/moonshotai/kimi-k2.7-code"]
  },
  // What may be used (src/harness/catalog.ts). Absent entries take their defaults.
  "catalog": {
    "harnesses":   { "pi": { "enabled": true } },
    "connections": {
      "pi/openrouter": {
        "enabled": true,
        "models": "pick",                         // "pick": only models switched on; "all": every model it offers
        "budgets": [{ "window": "day", "usd": 20, "action": "warn" }],   // or "hold"; windows: day, week, month
        "notes": "team key, $200/month limit set on OpenRouter"
      }
    },
    "models": {
      "claude/subscription/opus": { "efforts": { "max": false }, "notes": "hard bugs", "tags": ["careful"] },
      "pi/openrouter/deepseek/deepseek-v4-pro": { "enabled": true, "tags": ["cheap"] },
      "claude/subscription/claude-fable-6": { "added": true, "enabled": true }   // an id the person typed in
    }
  }
}
```

**Defaults.** A harness and a connection are on unless switched off. A connection's models are `pick` (off until switched on) for hosted pi providers, whose catalogs list hundreds of models, and `all` for Claude Code and for servers the person runs (`pickByDefault`). An effort level is on unless switched off for that model.

The UI and the CLI change `catalog` through one function, `applyCatalog(current, ops)`, with operations `switch`, `mode`, `budgets`, `note`, `add`, `forget`, `privacy` and `checked` (`CatalogOp`). Never write `catalog` by hand in code: go through it, so validation holds.

## Where your code goes: providers that may train on it

Every model carries an answer to "may its provider train on what Radar sends it?" (`src/harness/data-use.ts`, from each adapter's `dataUse`). Radar sends a model the person's code, tickets and conversations, so this is a first-class property of a configuration:

| Answer | Meaning | Examples |
|---|---|---|
| `no` | Not trained on | a server you run; the Anthropic API and OpenAI API (commercial terms); OpenRouter when pi asks it for providers that don't train |
| `setting` | The account's own setting decides, and Radar can't read it | `claude/subscription` (claude.ai privacy settings), `codex/subscription` (ChatGPT's "Improve the model for everyone"), OpenRouter without Radar's routing (your account's privacy settings), the Gemini API (free tier trains) |
| `may` | The provider may train on it | an OpenRouter model none of whose providers is on OpenRouter's no-training list |
| `unknown` | Radar doesn't know the provider's terms | pi's other hosted providers |

- **OpenRouter's list** of endpoints that don't train (zero retention, or retention for safety only) is public (`GET https://openrouter.ai/api/v1/endpoints/zdr`). Radar fetches it with no key, keeps it a day (`<home>/cache/openrouter-no-training.json`), and marks a model `may` when no provider for it is on the list.
- **The person checks a connection** (`checked` on the connection; "I've checked: it doesn't train" on the Models page, `radar models checked <connection>`) once they've turned training off in that account or read its terms. A checked `setting` or `unknown` counts as `no` (`trainsFor`). A check can't vouch for a `may`.
- **The switch** `catalog.privacy.noTraining` ("Never use models that may train on my code", `radar models privacy on`) makes `layerOff` refuse every configuration that isn't `no` after checks, harness defaults included, so the conductor, `runRole` and the lead all skip them. Turning it on also writes pi's per-request routing for OpenRouter (`compat.openRouterRouting.data_collection: "deny"` in pi's `models.json`, `setPiOpenRouterPrivate`), so OpenRouter itself only picks providers that don't train; turning it off removes only that key. Codex can't send OpenRouter's routing per request, so `codex/openrouter` stays `setting`: the person's OpenRouter account decides.
- **Someone else's data** (a customer's Intercom conversation, an `Inbound` marked `private`) goes only to a configuration that is `no` after checks, whatever the switch: `runRole(…, { private: true })` skips the rest (`keepsPrivate`) and, when none is left, fails with "not run:" and why (`privateBlocked`), so the triage pass leaves the items waiting rather than marking them failed.
- Both are the person's: the policy refuses `radar models privacy on|off` and `checked` from agents. The lead reads each model's answer in `radar models brief` and doesn't route code to a `may` model without asking.
- **Terms change.** `TERMS` in `data-use.ts` holds each answer with its source and the date it was checked; update it when a provider changes theirs.

## Availability: when a configuration can run

A configuration runs only when all of these hold, checked in this order (`pickRoute` in `routes.ts`, with the predicates the caller passes):

1. **Its harness is installed** (`claude` or `pi` on the PATH).
2. **No layer is switched off**: `layerOff(cfg, route, {custom, supported})` in `catalog.ts` returns why, or null. It checks harness, connection, model (including `pick` mode) and, for a configuration with `@effort`, that the model has that level and it isn't switched off.
3. **It isn't held**: `routeHold(db, now, route)` in `src/harness/holds.ts`, the one answer every start asks (through `heldWhy` in `src/harness/index.ts`, with the cap below). A hold comes from the agent's own words: a usage limit (`isUsageLimit`, which also matches providers' credit errors such as OpenRouter's 402 "Insufficient credits" and "Key limit exceeded"), a lost login (`isLoggedOut`), or several quick deaths in a row. A usage-limit hold lasts until the reset the message names, with one probe worker an hour before that (`LIMIT_PROBE_MS`). Most holds are the connection's (`agentsFailing(db, now, account)`). A usage limit that is one model's own (`isModelLimit`: the harness says to switch to another model, as Cursor's plans do when one model's usage runs out) holds only that model on that connection, at every effort (`agentsFailing(db, now, account, model)`); the connection's other models keep running. `radar resume` ends every hold; `radar resume <connection>` ends that connection's, its models' included; `radar resume <connection>/<model>` ends one model's.
4. **Its connection isn't over a cap set to hold**: `budgetHold(db, cfg, account, now)` in `catalog.ts`. Spend is the sum of `usage.cost_usd` for the connection since the window started (local midnight, Monday, or the 1st). A cap set to `warn` never holds; the conductor emits `budget_reached` once per window and the lead hears it.
5. **The machine offers it** (for display): `stateOf` in `models-view.ts` marks a configuration `missing` when its connection isn't ready or doesn't list the model.

A provider's own limits are the real ones. Radar's caps are the person's own budget, tracked from Radar's records so they can be compared with what the provider reports.

**Holds and caps belong to a connection, not a harness.** A limit on `claude/subscription` holds only the configurations on it; a role whose list goes on to `pi/openrouter/…` keeps working. A model's own limit narrows that to the model: the hold's `workers_held` and `limit_lifted` events name it (`model`). Agent exits record their connection and configuration (`agent_exit` payload `account` and `route`), and so do workers (`workers.account`, `workers.route`) and the conductor's claims (`claimed` payload `account` and `route`, so a start that fails before its agent launches still counts on its connection); exits from before connections existed count as `claude/subscription` (`ACCOUNT_SQL`, `WORKER_ACCOUNT_SQL`).

**What shows a connection works again** is a run that started after it failed and got going: one that lasted past `QUICK_CRASH_MS`, or ended well. A run that began before the failure and ends after it says nothing about after, so its exit is ignored (an exit `at - ms` before the failure's `at`): it neither ends the hold nor counts as the probe. The same goes for the lead's way back.

## Choosing by fit

The lead never picks a model, and a ticket never names one: the lead writes a ticket's profile (kind, facets, size) and its risk, and the fit module's route advisor (`src/fit/route.ts`, `docs/plans/matching.md` step 3) chooses among the role's configurations. It runs first in the advisors' chain, for a ticket with a profile once a fit exists, among the configurations that can run now (`RouteQuestion.runnable`), with each one that leaves its effort open joined by the effort variants the newest fit has numbers for:

1. **Needs**: a configuration whose model's facts (`MODEL_FACTS`) say it can't take the kind's work (`WorkKind.needs`: tool calls, input modalities, context) is dropped; an unknown fact keeps it.
2. **The floor**: kept only if its fit at p20 (ability and horizon each 0.84 sd lower) reaches the person's floor for the ticket's stakes (`riskOf`) and check (checkability ≥ 3 is strong): 0.6 / 0.75 standard, 0.85 / 0.9 full, set with `radar fit floor`.
3. **Expected cost**: `cost(c) + (1 − fit) × failure cost`, with fit drawn from each one's posterior 400 times; each that cleared keeps a 5% share, the rest shared by how often it came out cheapest, and the pick is drawn from the shares. Its share is `p`. A run's cost is its configuration's mean in the usage log (3 runs or more), else its model's price for a typical run's tokens on its harness; a miss costs what failed tickets of the kind cost in all (5 or more), else three runs of the dearest candidate.

`radar fit routing` is the person's (`fit_settings`, refused to agents in code and by `BASH_RULES`): `shadow` (the default) keeps the list and logs the choice on `route_chosen`; `on` puts the pick first, then the others that cleared by expected cost, and drops the rest; with none cleared it orders by fit, marks the decision `noFit` and the lead hears it (news on `route_chosen`). `radar fit why <ticket>` reads it back; the `fit-floor` invariant checks no run started below its floor while on, unless no-fit or an experiment's arm.

## From a configuration to a process

**Workers** (`src/conductor/conductor.ts`, `src/conductor/worker.ts`):

1. Each tick, the conductor places each ready ticket on a machine (`placeTicket`, `src/machines/machines.ts`), then picks its configuration: `routeForTicket` (through `routeForWork`, `src/harness/pick.ts`, the same choice the lead's briefing shows per role while a connection is held, except that only the conductor asks the advisors) reads `routesFor(cfg, role, tier, installed, ticket.model)` (the ticket's own configuration, else its role's routes, else `*`'s, else the legacy setting), lets the route advisors reorder that list, filter it or add to it as a chain (`advise`, `ROUTE_ADVISORS`, lowest `order` first: the fit module chooses by ability, floor and expected cost, then the evals module's A/B experiments pick a challenger among what it let through and its applied improvements reorder a list no advisor ordered, then the plugins module puts first what a ticket's skills need; each is told which configurations can run now, and none may add back one an earlier advisor dropped; never when the ticket names its own model; without a module that advises, the list stands as written), and takes the first one `pickRoute` lets through. A role that pins an effort (`effort:` in its file) has it set on every configuration in its list before the chain and after it. Every advisor that changed the list or tagged the run is recorded as `route_advised` (which advisor, why, and the configuration it ran on), so what the advisor measures can find it, and every one that answered is on `route_chosen` (`advisors`, with what each keeps to explain itself), with `p`, the product of what each drew. With none, the ticket waits and the log says why (`conductor.no_route`).
2. After a quick death or a hold, one worker goes first on what was held, the connection or its model (`probeState(db, now, scope)`): the first run claimed there after the failure, counted from its claim, before its agent has launched. The rest follow once it has lasted past `QUICK_CRASH_MS`; if it dies first, the next start is the next probe. Runs from before the failure don't count either way.
3. The conductor starts `radar work` with `RADAR_ROUTE=<configuration>` in its environment and records the route, connection and machine on the `workers` row.
4. The worker parses `RADAR_ROUTE`, picks the harness (`harnessByName`, from the registry), works out the effort (`effortFor`), adds the connection's environment (the adapter's `connectionEnv`: a key from the vault for a connection on an API key; on a subscription, any key the shell exports withheld), passes the connection itself to the harness (`RunSpec.connection`: Codex needs it to pick its provider), and runs. When it exits, `recordExit` records the connection, and `recordUsage` writes the configuration, connection and effort to `usage`.
5. pi exits 0 even when its last model call failed. The worker reads the failure from pi's own events (`stopReason: "error"`) and treats the run as failed, so a provider's limit holds its connection.

**One-shot runs** (`runRole` in `src/harness/index.ts`: reviewers, the verifier, the ingester, the sleep pass): same lists and checks, from the role's own routes: a ticket's own configuration is for its worker, never its reviewers or verifier. A stop because the agent is down records an `agent_exit` with its connection and no ticket, so the connection is held for everyone, workers included, and the ticket loses no attempt. The next configuration then runs the same task. A caller can instead give `runRole` one configuration (`route`: the gate's Codex), which runs only if `routeBlocked` allows it (switched on, its connection not held), and otherwise fails with `not run: <why>`, with nothing started.

**The lead** (`LeadSessions` in `src/lead/sessions.ts`, `src/lead/fallback.ts`): the lead starts on its first runnable configuration (`attendedRoute`). While it runs, `radar lead` reads the session's own log every two seconds. That works for every harness whose adapter declares a `sessionLog`: Claude Code's transcript, pi's session file, and Codex's rollout (the first one begun in the lead's folder after the session started). Grok Build declares none (its conversation is in a store Radar can't read line by line). When a failed model call says the agent is down, or the connection reaches a cap set to hold, it ends the session. An adapter's `sessionLog.message` decides what counts as a failed call: Claude Code's interactive session doesn't fail a call at a usage limit, it pauses with a system line ("Usage limit reached · set to continue automatically at 2:10pm"), and `claudeMessage` reads that as the agent down (its grace note before the pause isn't). Those words are each harness's own and change as it updates, so two signals don't depend on them. Once the lead's connection is held at a limit or a lost login (`agentsFailing` for its connection, because a worker on it said so on any harness), the lead moves too, at its next quiet moment (the tab quiet and nothing typed in its box), never mid-turn. And when it stops answering (`stalled`, from `src/lead/pulse.ts`): a message reached it (its prompt hook, or Radar typing into its tab) and for `LEAD_STALL_MS` (five minutes) since it has called no tool and ended no turn (its pre-tool and stop hooks, which every adapter wires) while its tab sat quiet. Then its connection's limit check decides: one that doesn't go through moves the lead (the exit is marked `stalled`, and going back needs a check that goes through), one that does means it's only slow and it stays. A harness with no limit check moves on the silence alone and goes back no sooner than `LIMIT_HOLD_MS` later. A lead with no other configuration keeps its session. A stalled session holds no workers: they find out on their own runs. A harness that quits on a limit, rather than reporting it and waiting, is caught too: the log is read once more when the session exits by itself. Then it records the stop so workers on the same connection hold too, and opens a new session on the lead's next configuration, with a summary of the conversation so far (`summarize`) in its first message. The person sees a line saying it switched (`lead_switched` event).

**The lead goes back** when its first configuration is usable again. While it runs on one that isn't the first it could use, it looks every five minutes (`LEAD_RETURN_POLL_MS`): `attendedRoute` names a configuration ahead of the current one whose connection isn't held or capped. Before switching it needs proof the limit is gone, so the lead is never the probe: a run on that connection that started after its last stop and got going, a `limit_lifted` (or `radar resume`) since that stop, or a limit check of its own that goes through (`checkLimit`, which records `limit_lifted` for the workers too). When the stop was the model's own limit, the proof must be about that model (a run on it, a lift naming it or none, a check on it). A check that still meets the limit changes nothing until the next look; a harness with no `limitCheck` goes back once the hold ends. Then it waits until the session is at rest (`atRest`): its hooks, which every adapter wires, show its last turn ended after the last message reached it and after its last tool call, 30 seconds ago (`leadRestingSince` in `src/lead/pulse.ts`, from the stop hook's `lead-done` cursor), and nothing is typed in its input box. Only before any turn has ended in the session does it go by the tab instead: not working, the screen unchanged for 30 seconds. A tab's look is each harness's own (a status that never reads idle, a clock redrawn in its status line), so it's never what holds the lead on its fallback. Outside Herdr there's no box to see, and it stays. A way back that has waited more than ten minutes records `lead_return_waiting` once, with what it waits on. It records `lead_switched` with "preferred configuration available again", resumes the conversation it had on that harness before the fallback (same id), and carries what happened meanwhile in its first message: the conversation's last turns where the fallback's log can be read, else what was typed into its tab (the adapter's `typedLog`: Grok Build's prompt history, Radar's own `[radar]` and `[conductor]` lines left out) and what the lead did, from the event log. The `lead-returns-after-reset` invariant catches a lead still on its fallback ten minutes after its connection was shown usable again; a run that began before the stop and ended after it shows nothing. It reads stops from a week before its window and reports by deadline, so the hourly check catches a stop hours before its lift.

**Every session opens with a first message** (`FIRST_MESSAGE`, or the switch's own): typed into the lead's tab through `deliverToLead` (`src/lead/deliver.ts`) when `radar lead` runs in Herdr, otherwise given to the harness as its opening prompt (Claude Code takes one on a resumed conversation too).

**Settings changes apply live.** The conductor re-reads config.json when it changes (`followConfig`); the UI's model endpoints read it fresh.

## What the lead knows when choosing

- **`radar models brief`** (`modelsBrief`): every configuration switched on, with its price per million tokens, the effort levels left on, its record here, the person's tags and notes, and which connections are held.
- **The record** (`scorecards` in `models-view.ts`, 30 days): runs, average cost and seconds per run from `usage`, and how often the code its runs wrote passed the review gate the first time (`review_runs`, matched through `workers.route`).
- **Its instructions** (`defaults/prompts/operating.md`, "Models"): match the configuration to the work (a frontier model at high effort for a hard or risky change; something cheap and fast for research, small fixes and small reviews), say which it chose and why when it files, keep each role's list two or three deep across different connections, and suggest cheaper configurations when a cap is reached.
- **News** (`src/lead/wake.ts`): `workers_held`, `budget_reached` and holds on its own connection reach it with the person's next message or as its turn ends (see "How the lead hears news" in `docs/ARCHITECTURE.md`).

## Small models

A small model (tagged `small` on the Models page, or any model on a server the person runs unless tagged `frontier`: `isSmall` in `src/harness/pick.ts`) is cheap and weak at judgement. Code work on one is guarded so its misses don't turn into frontier review rounds (`docs/plans/small-models.md`):

- **Planned first.** When the conductor would start a code ticket on a small model and it has no plan, it files a `planner` ticket (read-only, never on a small model) that blocks it, unless its brief already has a spec (`Files:` and `Lines:` lines, for a change too small to be worth a planning run). The plan's `Files:` and `Lines:` lines are the spec (the paths on the `Files` heading's line, or in the list under it; a note beside a path, or a qualifier on the heading such as `Files (one per line):`, isn't read as one); the worker gets the plan in its prompt, with a checklist (`SMALL_NOTE`). A planner that says the work isn't for a small model (`--outcome propose`) moves it to a frontier model.
- **Code checks before review** (`checkChange`, on every hand-back): commits on the ticket's branch, and a planned change inside its files and near its size. A miss goes back without a review (`check_failed`).
- **Moved early** (`escalate`, the `escalated` label, event `escalated`): a run past `smallRunMinutes` (stop kind `time`, no attempt spent), a second failed check, or one blocked review. The pin to the small model is cleared and small models are skipped for the ticket from then on.

## Discovery: what a machine offers

`discover()` in `src/harness/registry.ts` asks every adapter (cached ten minutes; `refresh` reads again):

- **Claude Code**: installed, and `claude auth status` (no credentials printed) says whether the subscription is logged in. `claude/api` is ready when Radar's vault holds `ANTHROPIC_API_KEY`. Models: `fable`, `opus`, `sonnet`, `haiku` (Claude Code resolves each alias to the newest), plus ids the person added.
- **pi**: `pi --list-models` (every model of every provider with a key or login, and every server in pi's `models.json`), `pi auth check --provider <p> --json` per provider (ready or not, and whether by API key or account login; never the key), and pi's catalog file `models-store.json` for prices, context windows and the thinking levels each model maps (`piEfforts`).
- **Codex**: `codex login status` (a ChatGPT plan or not) and `codex debug models` (its model catalog, with each model's effort levels and context window). `codex/api` is ready when the vault holds `OPENAI_API_KEY`, `codex/openrouter` when it holds `OPENROUTER_API_KEY`; OpenRouter's models are picked by hand (`radar models add codex/openrouter <model>`) and priced from pi's catalog when it has them.

`modelInfo(route)` (the registry, through the adapter) answers the same about one configuration from files and caches alone, cheap enough for every conductor tick. Keys for pi providers are written into pi's own `auth.json` (owner-only) and checked with `pi auth check`; servers go into pi's `models.json` with zero cost (`setProviderKey`, `saveServer`). Radar never reads a key back.

**A worker machine's own servers.** Each worker machine reports its discovery to the hub on every poll (`nodeOffers`): its harnesses, and per connection whether it's ready and, for a server it runs, that server's models. Placement checks them (`nodeCanRun`). The hub's own discovery can't see a server only a worker machine runs, so `nodeModels` names those models for `radar machine list`, and `withNodeServers` adds them to the hub's discovery in `modelsView`, as connections with `machines` set: the Models page switches them, role lists judge them, and the lead's `radar models brief` lists them with where they run. Placement still asks each machine (`nodeCanRun`).

`testRoute` proves a configuration can do the work: one small task that needs a tool call (read a file, report the word in it). Tool calling is what breaks on local models and servers, so a plain reply isn't enough.

## Where things are

| File | What |
|---|---|
| `src/harness/routes.ts` | Parsing and naming configurations; role lists; route advisors (`advise`); `pickRoute`; connection SQL for holds |
| `src/harness/catalog.ts` | The switches, `layerOff`, `effortFor`, spending caps, `applyCatalog` |
| `src/harness/registry.ts` | The harness registry: every adapter, `discover()`, `modelInfo`, `harnessModel`, `vetoWarning` |
| `src/harness/harness.ts` | `HarnessAdapter` (what an adapter declares and does), `Supports`, `HookIO`, `Harness` (how it runs) |
| `src/harness/offers.ts` | Discovery's shared types; pi's discovery, keys and servers |
| `src/harness/models-view.ts` | The view the UI, the CLI and the lead share; scorecards; `testRoute` |
| `src/harness/index.ts` | `runRole` with fallback, or on a configuration it's given (`routeBlocked`); `connectionEnv`; `recordUsage` |
| `src/harness/kit.ts`, `down.ts`, `holds.ts`, `src/lib/effort.ts` | What adapters share: the stream's reduction (`StreamFold`), the hook, run and connection environments, effort mapping; the agent being down (`isAgentDown`, `resetTime`, with each adapter's `down` words); holds per connection and per model, read from the agent exits (`agentsFailing`, `routeHold`, `probeState`, `isModelLimit`) |
| `src/harness/claude/`, `pi/`, `codex/`, `grok/` | The adapters: discovery, model, effort, connections, hooks, error reporting, session logs, telemetry. How to write one: `src/harness/README.md` |
| `src/harness/pick.ts` | `routeForWork`: the configuration work starts on now (the conductor's and the briefing's), `isSmall` |
| `src/conductor/conductor.ts` | `routeForTicket`, holding and probing per connection, caps reached |
| `src/conductor/worker.ts` | A worker's run on its configuration |
| `src/lead/fallback.ts`, `runLeadSessions` in `src/lead/sessions.ts` | The lead moving across configurations |
| `src/cli/commands/models/` | `radar models` |
| `packages/web/src/pages/Models.tsx` | The Models page |
| `test/routes.test.ts`, `test/harness-registry.test.ts`, `test/harness-contract.test.ts` (every adapter against the contract), `test/lead-fallback.test.ts`, `test/incidents/claude-limit-falls-to-pi.ts`, `weekly-limit-lifted.ts`, `lead-paused-at-limit.ts` (Claude Code's pause), `lead-follows-connection-hold.ts` (any harness's lead follows its connection's hold), `lead-stops-answering.ts` (a lead that goes silent, whatever it says), `lead-stays-on-fallback.ts`, `hold-ends-two-start.ts` and `hold-lifted-by-older-run.ts` (runs from before a hold), `model-limit-holds-connection.ts` (one model's limit), `test/holds.test.ts` | What keeps it working |

## Changing it

- **Keep the person's switches absolute.** Every path that picks a configuration passes `layerOff` as `blocked` to `pickRoute`: the conductor, `runRole`, the lead. A new path that starts an agent does the same. A route advisor only filters, reorders or adds: what the chain leaves goes through the same `pickRoute`.
- **Holds are per connection, or per model on one.** Anything that records an agent stopping records its `account` and `route`; anything that reads holds asks `routeHold` for the configuration it would start (or passes the connection, and the model when it has one). A replay in `test/incidents/` covers falling through on a limit; extend it when the rules change.
- **Adding a harness** is writing one adapter (`HarnessAdapter` in `src/harness/harness.ts`) in a folder of its own (`src/harness/<name>/`) and listing it in `ADAPTERS` (`src/harness/registry.ts`). Nothing else branches on a harness's name: the configuration syntax, the catalog, the settings, the docs site's pages, the hook entry point, the agent environment, the Models page and the lead's fallback all ask the adapter. `src/harness/README.md` is the guide: what an adapter must do and may do, what core and the kit give it, the steps (copy `src/harness/grok/index.ts`, declare, list it, add its fixture to `test/harness-contract.test.ts` and its `<Harness>` block to the quickstart), and how to verify one safely. Two rules that are easy to miss:
  - **Hooks and tools.** Load the hooks for each run (Claude Code's `--settings`, Codex's `-c`, Grok Build's `--plugin-dir`, pi's `--extension`), never by writing the person's config. Wire the pre-tool hook through `hookCommand` (`src/lib/self.ts`), which exits 2 to refuse the call when Radar can't run. Always give the role's tools as an explicit allowlist, in the ids the flag takes: Grok Build's `--tools` takes ids like `run_terminal_cmd`, and a name of no tool leaves every tool available.
  - **A harness without a hard veto** (one whose agent only asks permission when it chooses to, like an ACP agent) still runs, because the choice is the person's. The Models page and `radar models` show a warning on its card, and on every role that changes things and lists it (`vetoWarning`). A generic ACP adapter for the long tail (Goose, OpenCode, Gemini CLI…) is next in `docs/plans/machines.md`.
- **Adding a connection to an existing harness**: for pi, add the provider to `PI_PROVIDERS` (its id, name and key variable). For Claude Code or Codex, add it to the adapter's discovery and to its `connections`. Each is a `KeyedConnection`: the vault secret, the variables its key travels in, and the variables from your shell to withhold. `connectionEnv` and `hubSecret` follow from them. Codex's are in `CONNECTIONS` in `codex.ts`, with a provider URL for a third party. A `codex/api` lead runs on Radar's own `openai-api` provider with `env_key` `RADAR_CODEX_KEY`, because the interactive app reads neither `CODEX_API_KEY` (only `codex exec` does) nor `OPENAI_API_KEY`. Whatever the connection, the interactive command must be as isolated as the headless one.
