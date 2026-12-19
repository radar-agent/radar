# Models: harnesses, connections, models and effort

Every agent Radar starts runs on a configuration: a harness, a connection, a model and an effort. The person decides which of these can be used. The lead chooses among them for each kind of work. Then the conductor, the worker and every other kind of agent run turn that choice into a process. Read this before changing anything in `src/harness/`, the conductor's start loop, or the Models page.

## The four layers

Every agent run has a **configuration**, whether it's a worker on a ticket, a reviewer in the gate or the lead's conversation. A configuration has four layers, written `harness/connection/model@effort`.

| Layer | What it is | Examples | Kept in |
|---|---|---|---|
| **Harness** | The agent runtime Radar starts as a process | `claude` (Claude Code), `pi`, `codex` (Codex), `grok` (Grok Build) | one adapter each, listed in `src/harness/registry.ts` |
| **Connection** | How the harness reaches models, and who pays. Usage limits and spending caps apply to a connection | `claude/subscription`, `claude/api`, `pi/openrouter`, `pi/openai`, `pi/ollama` (a server the person runs), `codex/subscription` (a ChatGPT plan), `codex/api`, `codex/openrouter`, `grok/cursor` (a Cursor plan), `grok/subscription` | discovered by each adapter |
| **Model** | The model itself | `opus`, `fable`, `deepseek/deepseek-v4-pro` on OpenRouter, `qwen3-coder:30b` on a server | discovered, plus ids the person adds |
| **Effort** | How hard the model thinks | Claude Code: `low`…`max` (`--effort`). pi: the levels each model maps (`--thinking`), from `off` to `max`. Codex: `low`…`max` per model (`model_reasoning_effort`). Grok Build: `low`…`high` (`--effort`) | per model |

Examples: `claude/subscription/opus@high`, `pi/openrouter/deepseek/deepseek-v4-pro`, `pi/ollama/qwen3-coder:30b@off`.

The effort is optional. Without one, a run uses the ticket's effort (`src/tasks/risk.ts`), moved to the nearest level the model has and the person left on. `claude` or `pi` alone means that harness's own default model. Older forms still parse: `claude:opus` is `claude/subscription/opus`, and `pi:openrouter/x/y` is `pi/openrouter/x/y`.

The code's names, in `src/harness/routes.ts`:

| Name | Meaning |
|---|---|
| `Route` | a parsed configuration `{harness, connection, model, effort}` (the code calls a configuration a route) |
| `routeText(r)` | its canonical string |
| `accountOf(r)` | its connection key, `harness/connection`, which holds and caps apply to |
| `modelKey(r)` | `harness/connection/model` without the effort, which model switches and scorecards are keyed by |
| `harnessModel(r)` | what the harness is told, from its adapter's `modelArg`. Claude Code and Codex take the model. pi takes `openrouter/deepseek/…` (provider/model) |

## Who controls what

| Who | Decides | How |
|---|---|---|
| **The person** | Which harnesses, connections, models and effort levels can be used. What each connection can spend. API keys and servers | the Models page ("What Radar may use"), `radar models enable\|disable\|reset\|pick\|add\|budget\|note\|key\|server` |
| **The person or the lead** | Which configuration each role runs on, best first. A ticket's own configuration | the Models page ("Who runs what"), `radar models route <role> …`, `radar new … --model`, `radar patch ticket <id> --model` |
| **Radar** | Which configuration actually runs now: the first in the list that's switched on, installed, and not held or capped | the conductor, `runRole`, the lead's launcher |

The policy engine enforces this split (`src/policy/policy.ts`). It refuses every agent, the lead included, the commands that change switches, caps, keys and servers. The lead can set routes and a ticket's `--model`, and send messages to workers. It chooses only among what the person switched on, and it can never switch anything on.

## Settings (config.json)

There are two settings. Both are validated when config loads (`src/lib/config.ts`):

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

**Defaults.** A harness and a connection are on unless switched off. An effort level is on unless switched off for that model. A connection's models are either `pick`, where each is off until switched on, or `all`. Each adapter sets the default (`pickByDefault`):

- `pick` for pi's hosted providers and `codex/openrouter`, whose catalogs list hundreds of models, and for Grok Build, whose Cursor plan lists dozens.
- `all` for Claude Code, Codex's own connections, and servers the person runs.

The UI and the CLI change `catalog` through one function, `applyCatalog(current, ops)`. Its operations are `switch`, `mode`, `budgets`, `note`, `add`, `forget`, `privacy` and `checked` (`CatalogOp`). Never write `catalog` by hand in code. Go through `applyCatalog`, so validation holds.

## Providers that may train on your code

Every model carries an answer to one question: can its provider train on what Radar sends it? The answer comes from `src/harness/data-use.ts`, built from each adapter's `dataUse`. Radar sends a model the person's code, tickets and conversations, so this is a first-class property of a configuration.

| Answer | Meaning | Examples |
|---|---|---|
| `no` | Not trained on | a server you run. The Anthropic API and OpenAI API (commercial terms). OpenRouter when pi asks it for providers that don't train |
| `setting` | The account's own setting decides, and Radar can't read it | `claude/subscription` (claude.ai privacy settings), `codex/subscription` (ChatGPT's "Improve the model for everyone"), OpenRouter without Radar's routing (your account's privacy settings), the Gemini API (the free tier trains) |
| `may` | The provider may train on it | an OpenRouter model none of whose providers is on OpenRouter's no-training list |
| `unknown` | Radar doesn't know the provider's terms | pi's other hosted providers |

- **OpenRouter's list** of endpoints that don't train is public (`GET https://openrouter.ai/api/v1/endpoints/zdr`). It covers endpoints with zero retention, or retention for safety only. Radar fetches it with no key and keeps it for a day (`<home>/cache/openrouter-no-training.json`). It marks a model `may` when none of its providers is on the list.
- **The person checks a connection** once they've turned training off in that account, or read its terms. They do it with "I've checked: it doesn't train" on the Models page, or with `radar models checked <connection>`. Either sets `checked` on the connection. A checked `setting` or `unknown` counts as `no` (`trainsFor`). A check can't vouch for a `may`.
- **The switch** `catalog.privacy.noTraining` is "Never use models that may train on my code" (`radar models privacy on`). With it on, `layerOff` refuses every configuration that isn't `no` after checks, harness defaults included. So the conductor, `runRole` and the lead all skip them. Turning it on also writes pi's per-request routing for OpenRouter (`setPiOpenRouterPrivate`). That's `compat.openRouterRouting.data_collection: "deny"` in pi's `models.json`, so OpenRouter itself picks only providers that don't train. Turning the switch off removes only that key. Codex can't send OpenRouter's routing per request, so `codex/openrouter` stays `setting`, and the person's OpenRouter account decides.
- **Someone else's data** goes only to a configuration that is `no` after checks, whatever the switch says. That covers a customer's Intercom conversation, or an `Inbound` marked `private`. `runRole(…, { private: true })` skips the rest (`keepsPrivate`). When none is left, it fails with "not run:" and the reason (`privateBlocked`). The triage pass then leaves the items waiting, rather than marking them failed.
- **Both are the person's.** The policy refuses `radar models privacy on|off` and `checked` from agents. The lead reads each model's answer in `radar models brief`, and doesn't route code to a `may` model without asking.
- **Terms change.** `TERMS` in `data-use.ts` holds each answer with its source and the date it was checked. Update it when a provider changes its terms.

## When a configuration can run

A configuration runs only when all of these hold. `pickRoute` in `routes.ts` checks them in this order, with the predicates the caller passes:

1. **Its harness is installed.** That's the adapter's `available()` (`installed` in `src/harness/registry.ts`). On a worker machine, it's the harnesses that machine reported.
2. **No layer is switched off.** `layerOff(cfg, route, {custom, supported})` in `catalog.ts` returns why, or null. It checks the harness, the connection and the model, including `pick` mode. For a configuration with `@effort`, it also checks that the model has that level and that it isn't switched off.
3. **It isn't held.** `routeHold(db, now, route)` in `src/harness/holds.ts` is the one answer every start asks. Starts ask it through `heldWhy` in `src/harness/index.ts`, together with the cap below. A hold comes from the agent's own words:
   - a usage limit (`isUsageLimit`), which also matches providers' credit errors, such as OpenRouter's 402 "Insufficient credits" and "Key limit exceeded"
   - a lost login (`isLoggedOut`)
   - several quick deaths in a row

   A usage-limit hold lasts until the reset the message names, with one probe worker an hour before that (`LIMIT_PROBE_MS`). Most holds are the connection's (`agentsFailing(db, now, account)`). Some usage limits are one model's own (`isModelLimit`). There the harness says to switch to another model, as Cursor's plans do when one model's usage runs out. That holds only that model on that connection, at every effort (`agentsFailing(db, now, account, model)`). The connection's other models keep running.

   `radar resume` ends every hold. `radar resume <connection>` ends that connection's holds, its models' included. `radar resume <connection>/<model>` ends one model's.
4. **Its connection isn't over a cap set to hold.** `budgetHold(db, cfg, account, now)` in `catalog.ts` checks this. Spend is the sum of `usage.cost_usd` for the connection since the window started: local midnight, Monday, or the 1st. A cap set to `warn` never holds. The conductor emits `budget_reached` once per window, and the lead hears it.
5. **The machine offers it.** This one is for display only. `stateOf` in `models-view.ts` marks a configuration `missing` when its connection isn't ready or doesn't list the model.

A provider's own limits are the real ones. Radar's caps are the person's own budget. Radar tracks them from its own records, so they can be compared with what the provider reports.

**Holds and caps belong to a connection, not a harness.** A limit on `claude/subscription` holds only the configurations on it. A role whose list goes on to `pi/openrouter/…` keeps working. A model's own limit narrows the hold to that model, and the hold's `workers_held` and `limit_lifted` events name it (`model`).

Everything that records a stop records its connection and configuration:

- agent exits (`agent_exit` payload `account` and `route`)
- workers (`workers.account`, `workers.route`)
- the conductor's claims (`claimed` payload `account` and `route`), so a start that fails before its agent launches still counts on its connection

Exits from before connections existed count as `claude/subscription` (`ACCOUNT_SQL`, `WORKER_ACCOUNT_SQL`).

**What shows a connection works again** is a run that started after the failure and got going. That means it lasted past `QUICK_CRASH_MS`, or ended well. A run that began before the failure and ends after it says nothing about the time after. So its exit is ignored (an exit `at - ms` before the failure's `at`). It neither ends the hold nor counts as the probe. The same goes for the lead's way back.

## Choosing by fit

The lead never picks a model, and a ticket never names one. The lead writes a ticket's profile (kind, facets, size) and its risk. Then the fit module's route advisor chooses among the role's configurations (`src/fit/route.ts`, `docs/plans/matching.md` step 3). It runs first in the advisors' chain, for a ticket with a profile, once a fit exists. It chooses among the configurations that can run now (`RouteQuestion.runnable`). A configuration that leaves its effort open is joined by the effort variants the newest fit has numbers for. The choice has three steps:

1. **Needs.** A configuration is dropped when its model's facts (`MODEL_FACTS`) say it can't take the kind's work. The kind's needs (`WorkKind.needs`) are tool calls, input modalities and context. An unknown fact keeps the configuration.
2. **The floor.** A configuration is kept only if its fit at p20 reaches the person's floor. At p20, ability and horizon are each 0.84 sd lower. The floor depends on the ticket's stakes (`riskOf`) and on how well its work can be checked, where checkability ≥ 3 is a strong check. At standard stakes the floor is 0.6 with a strong check and 0.75 with a weak one. At full stakes it's 0.85 and 0.9. Set them with `radar fit floor`.
3. **Expected cost.** Each configuration's expected cost is `cost(c) + (1 − fit) × failure cost`, with fit drawn from its posterior 400 times. Each one that cleared the floor keeps a 5% share. The rest is shared by how often each came out cheapest, and the pick is drawn from the shares. The pick's share is `p`. A run's cost is its configuration's mean in the usage log, once it has 3 runs or more. Before that, it's the model's price for a typical run's tokens on its harness. A miss costs what failed tickets of the kind cost in all, once there are 5 or more. Before that, it's three runs of the dearest candidate.

`radar fit routing` is the person's setting (`fit_settings`). Agents are refused it in code and by `BASH_RULES`. It has two values:

- `shadow`, the default, keeps the list and logs the choice on `route_chosen`.
- `on` puts the pick first, then the others that cleared, by expected cost, and drops the rest. When none cleared, it orders by fit and marks the decision `noFit`, and the lead hears it (news on `route_chosen`).

`radar fit why <ticket>` reads the decision back. The `fit-floor` invariant checks that no run started below its floor while routing was on. A no-fit decision and an experiment's arm are exempt.

## From a configuration to a process

**Workers** (`src/conductor/conductor.ts`, `src/conductor/worker.ts`):

1. Each tick, the conductor places each ready ticket on a machine (`placeTicket`, `src/machines/machines.ts`). Then it picks the ticket's configuration with `routeForTicket`, through `routeForWork` in `src/harness/pick.ts`. The lead's briefing shows the same choice per role while a connection is held, except that only the conductor asks the advisors. The choice goes like this:
   - **The list.** `routesFor(cfg, role, tier, installed, ticket.model)` gives the ticket's own configuration, else its role's routes, else `*`'s, else the legacy setting.
   - **The advisors.** The route advisors reorder that list, filter it or add to it, as a chain (`advise`, `ROUTE_ADVISORS`, lowest `order` first). Each is told which configurations can run now, and none can add back one an earlier advisor dropped. They don't run when the ticket names its own model. Without a module that advises, the list stands as written.
   - **The advisors, in order.** The fit module chooses by ability, floor and expected cost. Then the evals module's A/B experiments pick a challenger among what fit let through, and its applied improvements reorder a list no advisor ordered. Then the plugins module puts first what a ticket's skills need.
   - **The pick.** The conductor takes the first configuration `pickRoute` lets through.
   - **A pinned effort.** A role that pins an effort (`effort:` in its file) has it set on every configuration in its list, before the chain and after it.
   - **The record.** Every advisor that changed the list or tagged the run is recorded as `route_advised`, with which advisor, why, and the configuration the run ran on. That's how what the advisor measures can find the run. Every advisor that answered is on `route_chosen` (`advisors`, with what each keeps to explain itself), with `p`, the product of what each drew.
   - **No configuration.** The ticket waits, and the log says why (`conductor.no_route`).
2. After a quick death or a hold, one worker goes first on what was held, the connection or its model (`probeState(db, now, scope)`). That probe is the first run claimed there after the failure, counted from its claim, before its agent has launched. The rest follow once it has lasted past `QUICK_CRASH_MS`. If it dies first, the next start is the next probe. Runs from before the failure don't count either way.
3. The conductor starts `radar work` with `RADAR_ROUTE=<configuration>` in its environment. It records the route, connection and machine on the `workers` row.
4. The worker parses `RADAR_ROUTE`, then:
   - picks the harness from the registry (`harnessByName`)
   - works out the effort (`effortFor`)
   - adds the connection's environment (the adapter's `connectionEnv`). On an API key, that's the key from the vault. On a subscription, it withholds any key the shell exports.
   - passes the connection itself to the harness (`RunSpec.connection`), which Codex needs to pick its provider
   - runs

   When it exits, `recordExit` records the connection, and `recordUsage` writes the configuration, connection and effort to `usage`.
5. pi exits 0 even when its last model call failed. So the worker reads the failure from pi's own events (`stopReason: "error"`) and treats the run as failed. A provider's limit then holds its connection.

**One-shot runs** go through `runRole` in `src/harness/index.ts`: reviewers, the verifier, the ingester and the sleep pass. They use the same lists and checks, from the role's own routes. A ticket's own configuration is for its worker, never its reviewers or verifier. When a one-shot run stops because the agent is down, it records an `agent_exit` with its connection and no ticket. So the connection is held for everyone, workers included, and the ticket loses no attempt. The next configuration then runs the same task. A caller can instead give `runRole` one configuration (`route`), as the gate does for Codex. That runs only if `routeBlocked` allows it: switched on, and its connection not held. Otherwise it fails with `not run: <why>`, and nothing starts.

**The lead** (`LeadSessions` in `src/lead/sessions.ts`, `src/lead/fallback.ts`) starts on its first runnable configuration (`attendedRoute`).

While it runs, `radar lead` reads the session's own log every two seconds. That works for every harness whose adapter declares a `sessionLog`:

- Claude Code's transcript
- pi's session file
- Codex's rollout, the first one begun in the lead's folder after the session started

Grok Build declares none, because its conversation is in a store Radar can't read line by line.

The session ends when a failed model call says the agent is down, or when the connection reaches a cap set to hold. An adapter's `sessionLog.message` decides what counts as a failed call. For example, Claude Code's interactive session doesn't fail a call at a usage limit. It pauses with a system line ("Usage limit reached · set to continue automatically at 2:10pm"), and `claudeMessage` reads that as the agent down. Its grace note before the pause doesn't count.

Those words are each harness's own, and they change as the harness updates. So two more signals don't depend on them:

- **Its connection is held.** Once the lead's connection is held at a limit or a lost login, the lead moves too. That's `agentsFailing` for its connection, because a worker on it said so, on any harness. The lead moves at its next quiet moment, when the tab is quiet and nothing is typed in its box, never mid-turn.
- **It stops answering** (`stalled`, from `src/lead/pulse.ts`). A message reached it, through its prompt hook or Radar typing into its tab. Then for `LEAD_STALL_MS` (five minutes) it called no tool and ended no turn, while its tab sat quiet. Its pre-tool and stop hooks show this, and every adapter wires them. Its connection's limit check then decides. If the check doesn't go through, the lead moves. The exit is marked `stalled`, and going back needs a check that goes through. If the check goes through, the lead is only slow, and it stays. A harness with no limit check moves on the silence alone, and goes back no sooner than `LIMIT_HOLD_MS` later. A lead with no other configuration keeps its session. A stalled session holds no workers, because they find out on their own runs.

A harness that quits on a limit, rather than reporting it and waiting, is caught too. Radar reads the log once more when the session exits by itself.

When the lead moves, Radar records the stop, so workers on the same connection hold too. It opens a new session on the lead's next configuration, with a summary of the conversation so far (`summarize`) in its first message. The person sees a line saying it switched (`lead_switched` event).

**The lead goes back** when its first configuration is usable again. While it runs on one that isn't the first it could use, it looks every five minutes (`LEAD_RETURN_POLL_MS`). It looks for a configuration ahead of the current one whose connection isn't held or capped (`attendedRoute`).

Before switching, it needs proof the limit is gone, so the lead is never the probe. Any of these is proof:

- a run on that connection that started after its last stop and got going
- a `limit_lifted`, or `radar resume`, since that stop
- a limit check of its own that goes through (`checkLimit`, which records `limit_lifted` for the workers too)

When the stop was the model's own limit, the proof must be about that model. That's a run on it, a lift naming it or naming no model, or a check on it. A check that still meets the limit changes nothing until the next look. A harness with no `limitCheck` goes back once the hold ends.

Then the lead waits until the session is at rest (`atRest`). Its hooks, which every adapter wires, must show that its last turn ended after the last message reached it and after its last tool call. That turn must have ended 30 seconds ago or more (`leadRestingSince` in `src/lead/pulse.ts`, from the stop hook's `lead-done` cursor). And nothing can be typed in its input box. Before any turn has ended in the session, it goes by the tab instead: not working, and the screen unchanged for 30 seconds. A tab's look is each harness's own, such as a status that never reads idle, or a clock redrawn in its status line. So the tab's look is never what keeps the lead on its fallback. Outside Herdr there's no box to see, so the lead stays on its fallback.

A way back that has waited more than ten minutes records `lead_return_waiting` once, with what it's waiting on. When the lead goes back, Radar records `lead_switched` with "preferred configuration available again". The lead resumes the conversation it had on that harness before the fallback, with the same id. Its first message carries what happened meanwhile:

- the conversation's last turns, where the fallback's log can be read
- otherwise, what was typed into its tab, and what the lead did, from the event log. What was typed comes from the adapter's `typedLog`, such as Grok Build's prompt history, without Radar's own `[radar]` and `[conductor]` lines.

The `lead-returns-after-reset` invariant catches a lead still on its fallback ten minutes after its connection was shown usable again. A run that began before the stop and ended after it shows nothing. The invariant reads stops from a week before its window and reports by deadline. So the hourly check catches a stop hours before its lift.

**Every session opens with a first message**, `FIRST_MESSAGE` or the switch's own. When `radar lead` runs in Herdr, it's typed into the lead's tab through `deliverToLead` (`src/lead/deliver.ts`). Otherwise it's given to the harness as its opening prompt. Claude Code takes one on a resumed conversation too.

**Settings changes apply live.** The conductor re-reads config.json when it changes (`followConfig`). The UI's model endpoints read it fresh.

## What the lead knows when choosing

- **`radar models brief`** (`modelsBrief`) lists every configuration switched on. For each, it shows the price per million tokens, the effort levels left on, its record here, and the person's tags and notes. It also shows which connections are held.
- **The record** (`scorecards` in `models-view.ts`) covers 30 days. It has the runs, and the average cost and seconds per run, from `usage`. It also has how often the code its runs wrote passed the review gate the first time (`review_runs`, matched through `workers.route`).
- **Its instructions** (`defaults/prompts/operating.md`, "Models") tell it to:
  - match the configuration to the work. A hard or risky change gets a frontier model at high effort. Research, small fixes and small reviews get something cheap and fast.
  - say which configuration it chose and why, when it files a ticket
  - keep each role's list two or three deep, across different connections
  - suggest cheaper configurations when a cap is reached
- **News** (`src/lead/wake.ts`). `workers_held`, `budget_reached` and holds on its own connection reach it with the person's next message, or as its turn ends. See "How the lead hears news" in `docs/ARCHITECTURE.md`.

## Small models

A small model is cheap, and weak at judgement. A model counts as small when it's tagged `small` on the Models page. Any model on a server the person runs counts too, unless it's tagged `frontier` (`isSmall` in `src/harness/pick.ts`). Code work on a small model is guarded, so its misses don't turn into frontier review rounds (`docs/plans/small-models.md`):

- **Planned first.** Say the conductor would start a code ticket on a small model, and the ticket has no plan. The conductor files a `planner` ticket that blocks it. The planner is read-only, and never runs on a small model. The exception is a brief that already has a spec in `Files:` and `Lines:` lines. That's for a change too small to be worth a planning run. The plan's `Files:` and `Lines:` lines are the spec. Paths count on the `Files` heading's line, or in the list under it. A note beside a path isn't read as one, and neither is a qualifier on the heading such as `Files (one per line):`. The worker gets the plan in its prompt, with a checklist (`SMALL_NOTE`). If the planner says the work isn't for a small model (`--outcome propose`), the ticket moves to a frontier model.
- **Code checks before review** (`checkChange`, on every hand-back). The ticket's branch must have commits, and a planned change must stay inside its files and near its size. A miss goes back without a review (`check_failed`).
- **Moved early** (`escalate`, the `escalated` label, event `escalated`). A ticket moves off a small model after a run past `smallRunMinutes` (stop kind `time`, no attempt spent). It also moves after a second failed check, or one blocked review. The pin to the small model is cleared, and small models are skipped for the ticket from then on.

## Discovery: what a machine offers

`discover()` in `src/harness/registry.ts` asks every adapter what this machine offers. The answer is cached for ten minutes, and `refresh` reads again.

- **Claude Code.** Whether it's installed, and whether the subscription is logged in, from `claude auth status`, which prints no credentials. `claude/api` is ready when Radar's vault holds `ANTHROPIC_API_KEY`. The models are `fable`, `opus`, `sonnet` and `haiku`, plus ids the person added. Claude Code resolves each alias to the newest model.
- **pi.** Three sources:
  - `pi --list-models` gives every model of every provider with a key or login, and every server in pi's `models.json`.
  - `pi auth check --provider <p> --json`, run per provider, says whether it's ready, and whether by API key or account login. It never prints the key.
  - pi's catalog file `models-store.json` gives prices, context windows and the thinking levels each model maps (`piEfforts`).
- **Codex.** `codex login status` says whether a ChatGPT plan is logged in. `codex debug models` gives its model catalog, with each model's effort levels and context window. `codex/api` is ready when the vault holds `OPENAI_API_KEY`, and `codex/openrouter` when it holds `OPENROUTER_API_KEY`. OpenRouter's models are picked by hand (`radar models add codex/openrouter <model>`), and priced from pi's catalog when it has them.
- **Grok Build.** `grok models` says who it's signed in with, and lists its models. Signed in with Cursor, its connection is `grok/cursor`. Otherwise it's `grok/subscription`. It reports no prices.

`modelInfo(route)` answers the same question about one configuration, through the registry and the adapter. It reads only files and caches, so it's cheap enough for every conductor tick. Keys for pi providers are written into pi's own `auth.json`, which only the owner can read, and checked with `pi auth check`. Servers go into pi's `models.json` with zero cost (`setProviderKey`, `saveServer`). Radar never reads a key back.

**A worker machine's own servers.** Each worker machine reports its discovery to the hub on every poll (`nodeOffers`). That's its harnesses, and for each connection whether it's ready. For a server the machine runs, it's also that server's models. Placement checks them (`nodeCanRun`). The hub's own discovery can't see a server that only a worker machine runs. So `nodeModels` names those models for `radar machine list`. And `withNodeServers` adds them to the hub's discovery in `modelsView`, as connections with `machines` set. The Models page switches them, role lists judge them, and the lead's `radar models brief` lists them with where they run. Placement still asks each machine (`nodeCanRun`).

`testRoute` proves a configuration can do the work. It runs one small task that needs a tool call: read a file, and report the word in it. Tool calling is what breaks on local models and servers, so a plain reply isn't enough.

## Where things are

| File | What |
|---|---|
| `src/harness/routes.ts` | Parsing and naming configurations. Role lists, route advisors (`advise`), `pickRoute`, and the connection SQL for holds |
| `src/harness/catalog.ts` | The switches, `layerOff`, `effortFor`, spending caps, `applyCatalog` |
| `src/harness/registry.ts` | The harness registry: every adapter, `discover()`, `modelInfo`, `harnessModel`, `vetoWarning` |
| `src/harness/harness.ts` | `HarnessAdapter` (what an adapter declares and does), `Supports`, `HookIO`, `Harness` (how it runs) |
| `src/harness/offers.ts` | Discovery's shared types. pi's discovery, keys and servers |
| `src/harness/models-view.ts` | The view the UI, the CLI and the lead share. Scorecards, `testRoute` |
| `src/harness/index.ts` | `runRole`, with fallback or on a configuration it's given (`routeBlocked`). `connectionEnv`, `recordUsage` |
| `src/harness/kit.ts`, `down.ts`, `holds.ts`, `src/lib/effort.ts` | What adapters share. The stream's reduction (`StreamFold`), the hook, run and connection environments, and effort mapping. The agent being down (`isAgentDown`, `resetTime`, with each adapter's `down` words). Holds per connection and per model, read from the agent exits (`agentsFailing`, `routeHold`, `probeState`, `isModelLimit`) |
| `src/harness/claude/`, `pi/`, `codex/`, `grok/` | The adapters: discovery, model, effort, connections, hooks, error reporting, session logs, telemetry. How to write one: `src/harness/README.md` |
| `src/harness/pick.ts` | `routeForWork`, the configuration work starts on now (the conductor's and the briefing's). `isSmall` |
| `src/conductor/conductor.ts` | `routeForTicket`, holding and probing per connection, caps reached |
| `src/conductor/worker.ts` | A worker's run on its configuration |
| `src/lead/fallback.ts`, `runLeadSessions` in `src/lead/sessions.ts` | The lead moving across configurations |
| `src/cli/commands/models/` | `radar models` |
| `packages/web/src/pages/Models.tsx` | The Models page |
| `test/routes.test.ts`, `test/harness-registry.test.ts`, `test/harness-contract.test.ts` (every adapter against the contract), `test/lead-fallback.test.ts`, `test/incidents/claude-limit-falls-to-pi.ts`, `weekly-limit-lifted.ts`, `lead-paused-at-limit.ts` (Claude Code's pause), `lead-follows-connection-hold.ts` (any harness's lead follows its connection's hold), `lead-stops-answering.ts` (a lead that goes silent, whatever it says), `lead-stays-on-fallback.ts`, `hold-ends-two-start.ts` and `hold-lifted-by-older-run.ts` (runs from before a hold), `model-limit-holds-connection.ts` (one model's limit), `test/holds.test.ts` | What keeps it working |

## Changing it

- **Keep the person's switches absolute.** Every path that picks a configuration passes `layerOff` as `blocked` to `pickRoute`: the conductor, `runRole` and the lead. A new path that starts an agent does the same. A route advisor only filters, reorders or adds. What the chain leaves goes through the same `pickRoute`.
- **Holds are per connection, or per model on one.** Anything that records an agent stopping records its `account` and `route`. Anything that reads holds asks `routeHold` for the configuration it would start, or passes the connection, and the model when it has one. A replay in `test/incidents/` covers falling through on a limit. Extend it when the rules change.
- **Adding a harness** means writing one adapter (`HarnessAdapter` in `src/harness/harness.ts`) in its own folder (`src/harness/<name>/`), and listing it in `ADAPTERS` (`src/harness/registry.ts`). Nothing else branches on a harness's name. The configuration syntax, the catalog, the settings and the docs site's pages all ask the adapter. So do the hook entry point, the agent environment, the Models page and the lead's fallback. `src/harness/README.md` is the guide. It covers what an adapter must and may do, what core and the kit give it, and how to verify one safely. The steps are: copy `src/harness/grok/index.ts`, declare, and list it, then add its fixture to `test/harness-contract.test.ts` and its `<Harness>` block to the quickstart. Two rules are easy to miss:
  - **Hooks and tools.** Load the hooks for each run, never by writing the person's config. That's Claude Code's `--settings`, Codex's `-c`, Grok Build's `--plugin-dir` and pi's `--extension`. Wire the pre-tool hook through `hookCommand` (`src/lib/self.ts`), which exits 2 to refuse the call when Radar can't run. Always give the role's tools as an explicit allowlist, in the ids the flag takes. Grok Build's `--tools` takes ids like `run_terminal_cmd`, and a name that matches no tool leaves every tool available.
  - **A harness without a hard veto** still runs, because the choice is the person's. That's a harness whose agent asks permission only when it chooses to, like an ACP agent. The Models page and `radar models` show a warning on its card, and on every role that changes things and lists it (`vetoWarning`). A generic ACP adapter for the long tail (Goose, OpenCode, Gemini CLI…) is next in `docs/plans/machines.md`.
- **Adding a connection to an existing harness.** For pi, add the provider to `PI_PROVIDERS`, with its id, name and key variable. For Claude Code or Codex, add it to the adapter's discovery and to its `connections`. Each is a `KeyedConnection`: the vault secret, the variables its key travels in, and the variables from your shell to withhold. `connectionEnv` and `hubSecret` follow from them. Codex's are in `CONNECTIONS` in `src/harness/codex/index.ts`, with a provider URL for a third party. A `codex/api` lead runs on Radar's own `openai-api` provider, with `env_key` `RADAR_CODEX_KEY`. That's because the interactive app reads neither `CODEX_API_KEY` (only `codex exec` does) nor `OPENAI_API_KEY`. Whatever the connection, the interactive command must be as isolated as the headless one.
