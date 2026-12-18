<p align="center">
  <img src="assets/radar-logo.svg" alt="Radar logo: a pair of round glasses whose lenses are radar scopes" width="200">
</p>

<h1 align="center">Radar</h1>

<p align="center"><b>You decide what matters. Radar runs the rest.</b></p>

<p align="center"><a href="https://radar-agent.dev"><b>radar-agent.dev</b></a> · <a href="https://radar-agent.dev/docs/quickstart">Quickstart</a> · <a href="https://radar-agent.dev/docs">Docs</a> · <a href="https://radar-agent.dev/docs/changelog">Changelog</a></p>

Describe a piece of work once: its steps, and the decisions between them. Radar gives each step to an AI agent, a script or a person, follows it through, and brings you the calls you choose to keep. It can be the way your team answers a customer, a Monday review, a release, or building software, which Radar does out of the box. If a tool can reach it, a workflow can run it.

<p align="center"><img src="assets/docs/gifs/replay.gif" alt="A recorded run of a workflow called Fix a customer's records: a customer writes in about VAT charged twice; a researcher agent finds a tax rule that applied VAT twice on 14 invoices; a coder agent writes a correction; a reviewer agent checks it; the run pauses, amber, until you answer that you ran it; a rule sees the customer was affected; a writer agent drafts a reply in your voice; the run pauses again until you say send it" width="540"></p>
<p align="center"><sub>A recorded run of one workflow, for a fictional shop: agents do the steps that need judgement, a rule decides whether the customer is told, and the run waits, amber, at the two questions kept for you.</sub></p>

**You set the shape.** A workflow is a picture of how you want the work done: what starts it, each step, what happens when one goes wrong, and where a person decides. Draw it on the Flow page or describe it to Radar; change a step and every future run follows. Radar's own way of building software is one, built in.

**You choose how much waits for you.** Turn it up and Radar runs whole processes end to end; turn it down and it drafts while you decide. Either way it stops at the line you drew, and it can't move that line itself.

<p align="center"><img src="assets/docs/gifs/checkpoints.gif" alt="Six settings, each with its choices and default: work Radar plans for a workstream, a question in a workflow, a message other people will read, finished code, Radar changing its own workflows, Radar improving its roles. The presets Hands on, Radar's defaults and Hands off change how many of the six wait for you" width="720"></p>

**It reaches what you connect.** AI coding tools, models, where your code lives, Slack, Google, Intercom, Linear, any MCP server, plugins with new skills and steps, and more computers. Each connects once, in Radar, and every workflow can use it. Radar itself is a small core and ten modules, any one of which can be taken out.

<p align="center"><img src="assets/docs/gifs/plugs.gif" alt="What plugs into Radar around its core: AI coding tools, models, where your code lives, services and MCP servers, workflow steps, plugins, modules and other computers, each opening to its list" width="720"></p>

**It gets better on evidence.** Every step of every workflow is measured. Replay past runs through a new version or send it a share of new runs before it goes live, and run Radar's own development loop as a workflow in shadow beside its code. Radar tunes its own agents the same way and tells you with the numbers, as far as you allow.

<p align="center"><img src="assets/docs/gifs/shadow.gif" alt="Radar's development workflow deciding beside its code on 14 pull request rounds: at the live limit of 3 rounds it agrees on all 14; moved to 2 it agrees on 10, each difference listed; at 4 it agrees on 12" width="720"></p>

As it goes, Radar builds up what it knows about your world (your code, your decisions, how you like things done, what your team and customers say), and it records every step on your machine, so you can see what it did, what it cost and where your data went.

For developers: Radar drives **Claude Code**, **Codex**, **[pi](https://github.com/earendil-works/pi)** and **Grok Build** on a subscription, an API key or a model you run, on this machine or your others. A scheduler in plain code (no model) starts each task when its blockers are done, in its own working copy from a fixed pool; reviewer agents (up to two, on different models) and a verifier check the work before you see it; pull requests are followed to merge; every action an agent takes passes a guardrail first; and your MCP servers are signed in once, in Radar, not in each tool. It's a small core plus ten modules (services, ingest, self-checks, the self-improvement loop, agent tools, stage rules, workflows, plugins, issue trackers, task matching) that can each be taken out. Apache 2.0, one runtime dependency, no telemetry.

[![CI](https://github.com/radar-agent/radar/actions/workflows/ci.yml/badge.svg)](https://github.com/radar-agent/radar/actions/workflows/ci.yml) [![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSE) ![Node 26 LTS](https://img.shields.io/badge/node-26%20LTS-brightgreen) ![TypeScript 7](https://img.shields.io/badge/TypeScript-7-blue) ![Runtime dependencies: 1](https://img.shields.io/badge/runtime%20deps-1%20(TypeBox)-brightgreen) ![No telemetry](https://img.shields.io/badge/telemetry-none-brightgreen)


## Quick start

You need Node 26 (the current LTS), git, [Herdr](https://herdr.dev) (the terminal workspace Radar's tabs live in), and an agent CLI: [Claude Code](https://claude.com/claude-code), pi, Codex or Grok Build. The [quickstart](https://radar-agent.dev/docs/quickstart) has the steps for each.

```sh
npm install -g radar-agent   # or pnpm add -g radar-agent. The package is radar-agent; the command is radar
radar init      # checks your setup, then offers a 5-minute get-to-know-you (or skip straight to the demo)
radar demo      # a tiny project with a real bug
radar           # opens the workspace: watch an agent find the bug, fix it and hand back
```

The workspace opens with a **radar** tab to talk to it (plan work, ask what it knows, tell it how you like things done), an **inbox** tab with everything waiting on you, the **conductor**, the **logs**, and the **web UI**: a board, a blocker graph, your memory and rules, voices, repos, and every record, editable, updating live.

From source instead: `git clone https://github.com/radar-agent/radar && cd radar && pnpm install && pnpm add -g link:$PWD` (run `pnpm setup` once first if pnpm hasn't set up its global folder, then open a new terminal).

What `radar demo` looks like, from a real run:

```text
$ radar demo
Set up a demo project with a bug in it:
  ticket rd-r5hrhn   Fix the failing test
  ticket rd-yjxo4p   Document the fix   (blocked until the fix is done)

$ radar          # the ticket's tab, a real run:
starting a coder on claude in pool.noindex/demo/slot-1 (804 tokens of starting context, headless)
▸ Bash ls; cat package.json; git ls-files; npm test 2>&1 | tail -20
▸ Read sum.js
▸ Read sum.test.js
▸ Edit sum.js
▸ Bash npm test 2>&1 | grep -E "^ℹ (pass|fail)" && git add sum.js && git commit -q -m "Fix sum: add instead of subtract …"
▸ Bash radar done rd-r5hrhn --handoff "Bug was in sum.js:3: returned a - b instead of a + b. …"
The ticket is fixed, and `npm test` now passes (1 pass, 0 fail).
- Bug: `sum.js:3` subtracted the numbers (`a - b`) when it should have added them, so `sum(2, 3)` returned -1.
- Fix: changed it to `a + b` and committed it as `fe802a9` on `radar/fix-failing-test`.
- Handed back: the ticket is now in review and the checkout is back in the pool.
There's only one test, so a mistake on other inputs could still go unnoticed.
agent exited with 0  (15 s, $0.08)

$ radar status rd-r5hrhn done    # approve: "Document the fix" is unblocked and starts next, in the same checkout
```

Then point it at your own code: `radar repo add ~/code/my-app` and `radar new "Add rate limiting" --repo my-app`. The [getting-started guide](docs/GETTING-STARTED.md) walks through it, including troubleshooting, and [radar-agent.dev](https://radar-agent.dev/docs) has the guides, recipes and the full command and config reference.

## Why Radar is different

| Most agent tools | Radar |
|---|---|
| Leave the juggling to you: which task is next, what's blocked, what failed | Keep a **work graph**: tickets with priorities and blockers, and a queue in plain code that starts what's ready, retries what fails, and parks it for you after three tries instead of looping. |
| Make a fresh copy of your repo, and reinstall its dependencies, for every task | Keep a **fixed pool of checkouts** per repo and reuse them. Dependencies reinstall only when your lockfile changes. |
| Agree with you | Restate what you asked, raise its **strongest concern once, with evidence**, then do it your way. It changes its mind on evidence, not pressure, and a test checks that. |
| Forget everything when the chat ends | **Remember**: notes and beliefs, each with its evidence. When a fact goes stale, everything that depended on it is flagged. |
| Treat every passing remark as an order, or ignore what you said yesterday | Learn **rules from your edits**, propose them only when the evidence agrees, and let **only you** accept them. "Maybe we should…" stays a suggestion. |
| Tie you to one agent, model or machine | Run on **Claude Code, pi, Codex or Grok Build**, on a subscription, an API key or a model you run, on **this machine or your others**, with the **same guardrails** on each. When one hits a usage limit, the work moves to the next. |
| Run background daemons you can't see | Run everything in **named terminal tabs**. Close them and nothing of Radar is running. |
| Come as one block you take or leave | Are a **small core plus modules**: connected services, meeting ingest, self-checks, self-improvement, agent tools, stage rules, workflows, plugins, issue trackers and task matching each plug in through named extension points, and any one can be taken out with Radar still working. |
| Run one fixed pipeline | Let you **design workflows** as graphs (agents, scripts, Radar's own commands, MCP tools and questions for you), started by hand, on a schedule, by an event or by a webhook, then measure each step and improve them within limits you set. |
| Spend model calls on bookkeeping | Do everything that doesn't need judgment (queueing, git, scheduling, retrieval, rendering, the guardrails) **in plain code**. Agents start with about 1k tokens of context, built for their job. |

## What it does

- **Tickets with blockers.** File work, say what blocks what, and Radar starts each ticket when it's ready, best first. → [Architecture](docs/ARCHITECTURE.md#tickets-srctasksticketsts)
- **Parallel workers.** Each ticket gets an agent in its own tab, its own checkout and its own git branch. Work is handed back for your review, never pushed unless you set that up. → [The checkout pool](docs/ARCHITECTURE.md#the-checkout-pool-srcpoolpoolts)
- **Roles.** Coders, researchers, writers, analysts and a reviewer that checks work with fresh eyes. Each gets only the tools and context its job needs. → [defaults/roles](defaults/roles)
- **Any model, with fallback.** Each role runs on a list of configurations: harness (Claude Code, pi, Codex or Grok Build), connection (your subscription, an API key, a server you run), model and effort. Switch on what may be used at each level, cap spending per connection, and when one hits a usage limit the work moves to the next. → [Models](docs/MODELS.md)
- **A review gate.** A worker's code is reviewed and every finding verified before you see it; only real correctness or security problems go back as a round. → [Architecture](docs/ARCHITECTURE.md#the-review-gate-srcreviewgatets)
- **Pull requests followed to merge, on GitHub, Forgejo or Gitea.** Radar takes its own PRs through failing checks, conflicts and review threads, with a switch per PR for which ones to spend on. Or collect work on a local trunk (`radar trunk land`) and push it as one PR. Every push is a named command; agents never `git push`. → [Architecture](docs/ARCHITECTURE.md#pull-requests-srcprs-srcforge)
- **Steer it while it runs.** `radar tell` reaches a running worker between steps; `radar peek` shows what it's doing. → [Architecture](docs/ARCHITECTURE.md#talking-to-a-running-worker-srcconductortellts)
- **Memory.** `radar search` finds what you know across notes, decisions, meetings and tickets, and agents get the few records relevant to their task. → [Vision: memory](docs/VISION.md#memory)
- **Workstreams and checkpoints.** Group work into workstreams with a goal, reserved workers and a level of autonomy: from asking you about every batch to planning its own next work when it runs dry. Hold any stream, or everything, with a reason. → [Autonomy](https://radar-agent.dev/docs/automation/autonomy)
- **Connected to where your work lives.** Slack, Intercom, Google Drive, Docs, Sheets, Slides and Calendar, Linear and MCP servers feed what Radar knows and let it act; you choose, per action, whether what other people will read goes out on its own or waits for your OK. Radar holds MCP servers and their sign-ins itself (`radar mcp login`), so every harness gets them and switching harness never asks you to sign in again. → [Tools and services](https://radar-agent.dev/docs/integrations/tools-and-services)
- **Improves itself (RSI).** A recursive self-improvement loop measures, tests, applies and watches: `radar eval scorecard` shows how each configuration did on your real work; within the limits you set (`radar improve`), Radar tries a role's next configuration on some tasks, applies what wins and tells you with the numbers, and undoes a change that falls short. → [Radar improving itself](https://radar-agent.dev/docs/automation/improving)
- **Workflows you design.** Draw any process as a graph of steps: an agent's task, a script, one of Radar's commands, a call to an MCP tool, a question for you, a branch on a rule. Start it by hand, on a schedule, when something happens or from a webhook; begin from a starter (`radar flow starters`); try a change on a share of runs before it goes live. → [Workflows](https://radar-agent.dev/docs/automation/flows)
- **Plugins.** Add skills, roles and workflow steps in Claude Code's plugin format, from a folder, a git repo or a marketplace; Radar checks what each needs and installs it for every harness. → [Plugins and skills](https://radar-agent.dev/docs/using-radar/plugins)
- **Your issue tracker and the right model for each task.** A task's issue in Linear moves as the work moves, and each task is scored for kind, difficulty and size, so Radar can learn which model does which work well (choosing by it starts in shadow, recording what it would have picked). → [Issue trackers](https://radar-agent.dev/docs/integrations/issue-trackers), [Task profiles](https://radar-agent.dev/docs/automation/task-profiles)
- **Insights.** An event log of every change and a ledger of every model request and tool call, on your machine: what each task cost, what an agent was refused, what left your computer. → [Insights](https://radar-agent.dev/docs/insights)
- **Learning.** Edit what Radar wrote, and `radar sleep` turns your edits into proposed rules. `radar digest` shows what's waiting for you. → [Vision: rules](docs/VISION.md#rules)
- **Voices.** Writing profiles for you, your company or a character. Describe one, learn it from your old messages, or tune it by pasting back your edits. `radar write "…" --voice me`. → [Voices](docs/GETTING-STARTED.md#write-in-your-voice)
- **Styles.** One design-token file renders your documents and slide decks, so everything looks the same. `radar render plan.md --as slides`. → [Styles](docs/GETTING-STARTED.md#documents-and-decks-in-your-style)

## How it works

```mermaid
flowchart LR
  you([You]) -- tickets, rulings, edits --> db[(SQLite: tickets, memory, rules)]
  db --> conductor[Conductor tab: code, no model]
  conductor -- lease a checkout --> pool[Checkout pool: N reusable worktrees per repo]
  conductor -- open a tab --> worker[Worker: its configuration: harness, connection, model, effort]
  worker -- every tool call --> policy{Policy engine}
  policy -- allowed --> pool
  worker -- radar done --> db
  db -- edits --> sleep[Sleep pass] -- proposed rules --> you
  modules[Modules: services, ingest, invariants, evals, tools, workflows, flows, plugins, trackers, fit] -- extension points --> conductor
  modules -- rows and events --> db
```

- **A small core plus modules.** The core keeps the records, runs the queue and checks every tool call; modules (connected services, meeting ingest, Radar's self-checks, self-improvement, agent tools, stage rules, workflows, plugins, issue trackers, task matching) plug in through named extension points, share information only through the database, and can each be taken out. → [Core and modules](docs/ARCHITECTURE.md#core-and-modules)
- **One database** (Node's built-in SQLite) holds everything; every change is an event in an append-only log.
- **The conductor is plain code.** It claims ready tickets as leases with a fencing token, retries with backoff, and parks a ticket for you after three failures instead of looping.
- **The context compiler** builds each agent's first prompt from its role, your accepted rules for this repo, and what memory finds relevant, within a token budget.
- **The policy engine** decides every tool call, for every harness, before it runs: no pushing, no copying repos, no writing outside the agent's checkout, no touching Radar's config or your own setup.

The details are in [Architecture](docs/ARCHITECTURE.md), and the reasoning and research behind them in [Vision](docs/VISION.md).

## Safety and privacy

Agents run with your user's permissions, so Radar puts a policy engine in front of every tool call, by every tool, the shell included:
- no `git push`, PR creation or data sent to outside services (Radar pushes branches itself, and only if you configure a push remote);
- writes only in the agent's own checkout, temp dirs and Radar's documents: not your home, your other repos, a repo's `.git`, Radar's app, config, rules or roles;
- nothing that changes your setup (shell startup files, `~/.ssh`, git config, LaunchAgents, your agent tools' settings), and no reading `.env` files, credentials or private keys;
- on a pull request, only comments from people with standing in the repo become work.

It fails closed, and every denial is logged. It reads commands as the shell will, but it's a guardrail, not a sandbox: code an agent writes and then runs isn't checked. Use your harness's sandbox too when you can. [SECURITY.md](SECURITY.md) has the full model and its known gaps.

**Radar has no telemetry.** Your data stays in `~/.radar`. Once a day Radar downloads public lists of AI models and their benchmark scores, which carry nothing of yours. Agents talk only to the model provider you chose.

## What Radar doesn't do (yet)

- **The web UI is new.** It covers the board, the work graph, workstreams, inbox, workflows, plugins, models, machines, insights, memory, rules, voices, repos and every record; richer views (diffs, drag-and-drop) are on the [roadmap](docs/ROADMAP.md).
- **macOS first.** Linux should work (the macOS-only touches are skipped) but is less tested. Windows isn't supported.
- **Worker machines are new.** Other computers can run workers (`radar machine add`, `radar node run`; [Getting started](docs/GETTING-STARTED.md), section 8, or the Machines page). Tested between two homes on one Mac and live with a real agent; not yet across a real network of machines.
- **GitLab merge requests aren't followed yet.** Branches push to GitLab; GitHub, Forgejo and Gitea pull requests are followed.
- **Four harnesses.** Claude Code, pi (any provider, or a local model server), Codex (a ChatGPT plan, an OpenAI key or OpenRouter) and Grok Build (a Cursor plan or a Grok subscription). Adding another is one adapter, mostly description ([docs/MODELS.md](docs/MODELS.md)); agents that only speak ACP are next.
- **It doesn't merge or deploy for you.** It prepares the work and follows it; merging has no setting that gives it to Radar.

## Commands

| Command | What it does |
|---|---|
| `radar init` · `radar demo` · `radar doctor` | Set up and check, try a demo, diagnose problems |
| `radar` | Open the workspace: talk with Radar, your inbox, the conductor, the logs and the web UI |
| `radar ui` · `radar inbox` | The web UI (local only, token-protected); everything waiting on you |
| `radar new` · `ready` · `list` · `show` · `status` | Tickets |
| `radar block <id> --by <id>` · `radar relate` | Blockers and links |
| `radar done <id> --handoff "…"` | Hand a ticket back (agents use this too) |
| `radar repo add` · `repo set` · `pool` · `land <id>` | Repos and their checkout pools; landing local work on its trunk |
| `radar models` | What models may be used, who runs what, keys and servers, spending caps, tests |
| `radar tell <id> "…"` · `peek <id>` | Message a running worker between its steps; see what it's doing |
| `radar pr list` · `pr shepherd on\|off` · `pr round` | Pull requests Radar follows, and which it works on |
| `radar mcp` · `mcp login <name>` · `connect` | MCP servers and services, signed in once for every harness |
| `radar search` · `digest` · `sleep` | Memory and learning |
| `radar eval scorecard` · `improve` | How each configuration does on your work; your limits on Radar improving how roles run |
| `radar write` · `voice …` · `render` | Writing, voices, documents and decks |
| `radar review` · `eval sycophancy` | Fresh-eyes review; the pushback test |
| `radar get` · `create` · `patch` · `delete <resource>` | Every record, the same way (`radar schema` lists them) |
| `radar logs --follow` · `usage` | What every process is doing; tokens and cost |

`radar help` has the full list, and the [command reference](https://radar-agent.dev/docs/reference/cli) every flag.

## Documentation

| Read | For |
|---|---|
| [radar-agent.dev](https://radar-agent.dev/docs) | The docs site: quickstart per harness, guides, recipes, and the command and config reference (every page also as Markdown for agents: add `.md`) |
| [Getting started](docs/GETTING-STARTED.md) | Install, the demo, your first repo, voices and styles, troubleshooting |
| [Architecture](docs/ARCHITECTURE.md) | How it's built: the core, the modules and how information moves between them, and the invariants it keeps |
| [Models](docs/MODELS.md) | Harnesses, connections, models and effort: what may be used, who runs what, how the lead chooses |
| [Vision](docs/VISION.md) | What Radar is for, where it's going, and the research behind each decision |
| [Roadmap](docs/ROADMAP.md) | What we're building next |
| [Security](SECURITY.md) | Threat model, reporting a vulnerability |
| [Contributing](CONTRIBUTING.md) | Dev setup, project map, how to add a feature as a module, a role, skill or harness |

## FAQ

**Does it cost anything?** Radar is free. Agents use the subscriptions you already have (Claude through Claude Code, ChatGPT through Codex, Cursor through Grok Build) or a provider account (through pi). `radar usage` shows tokens and cost per role.

**How is it different from running Claude Code in a few worktrees?** You get a queue with blockers, workers that start themselves, a pool that never multiplies checkouts, memory and learned rules that reach every agent, a reviewer, and one set of guardrails, plus logs of all of it.

**Will it change my code without asking?** Workers commit only to their own `radar/<ticket>` branch, in their own checkout, and nothing is ever merged for you. On a repo whose remote is on GitHub (with `gh` logged in), a ticket that passes review is pushed and opened as a pull request for you to merge; `radar repo set <repo> --land local` keeps a repo's work on your machine instead.

**Why Apache 2.0?** We want Radar adopted and forked freely, with no CLA, by companies and hobbyists alike. Apache 2.0 is as permissive as MIT and adds an explicit patent grant from every contributor, which matters for a project that takes contributions without a CLA. Its one runtime dependency, TypeBox (MIT), describes its database contracts; the web UI's bundled libraries and fonts are listed with their licenses in `ui/THIRD-PARTY-NOTICES.txt`.

## Contributing

Questions and where to get help: [SUPPORT.md](SUPPORT.md). Bug reports, ideas and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md). AI-assisted code is fine, as long as you understand and can explain every line you submit.

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE).
