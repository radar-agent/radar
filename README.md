<p align="center">
  <img src="assets/radar-logo.svg" alt="Radar logo: a pair of round glasses whose lenses are radar scopes" width="200">
</p>

<h1 align="center">Radar</h1>

<p align="center"><b>You decide what matters. Radar runs the rest.</b></p>

<p align="center"><a href="https://radar-agent.dev"><b>radar-agent.dev</b></a> · <a href="https://radar-agent.dev/docs/quickstart">Quickstart</a> · <a href="https://radar-agent.dev/docs">Docs</a> · <a href="https://radar-agent.dev/docs/changelog">Changelog</a></p>

<p align="center"><a href="https://www.npmjs.com/package/radar-agent"><img src="https://img.shields.io/npm/v/radar-agent?logo=npm&label=radar-agent&color=cb3837" alt="radar-agent on npm"></a></p>

Describe the type of work you want Radar to do. Radar builds a custom workflow for you. Each step is configured for how you like to get things done, giving you control where you want it and automating the rest.

Radar comes with a workflow for building software: agents write the code, other agents review it, and Radar follows each pull request until you merge it. You can add workflows for anything else, like answering customers, a weekly review or preparing a release. If there's a tool for it, a workflow can use it.

<p align="center"><img src="assets/docs/gifs/replay.gif" alt="A recorded run of a workflow called Fix a customer's records: a customer writes in about VAT charged twice; a researcher agent finds a tax rule that applied VAT twice on 14 invoices; a coder agent writes a correction; a reviewer agent checks it; the run pauses, amber, until you answer that you ran it; a rule sees the customer was affected; a writer agent drafts a reply in your voice; the run pauses again until you say send it" width="540"></p>
<p align="center"><sub>A recorded run of one workflow, for a fictional shop: agents do the steps that need judgement, a rule decides whether the customer is told, and the run waits, amber, at the two questions kept for you.</sub></p>

**You describe the work, Radar builds the workflow.** Tell Radar what you want done, and it builds the graph of steps and decisions. Change any step, by asking Radar or on the Flow page, and every run after that follows it. Radar's own way of building software is a workflow too.

**You decide what needs your OK.** Let Radar run a whole process by itself, or have it draft things for you to approve. It can never give itself more freedom than you allowed.

<p align="center"><img src="assets/docs/gifs/checkpoints.gif" alt="Six settings, each with its choices and default: work Radar plans for a workstream, a question in a workflow, a message other people will read, finished code, Radar changing its own workflows, Radar improving its roles. The presets Hands on, Radar's defaults and Hands off change how many of the six wait for you" width="720"></p>

**It works with the tools you already use.** AI coding tools, GitHub, Slack, Google, Intercom, Linear and more. Connect each one once, and every workflow can use it.

<p align="center"><img src="assets/docs/gifs/plugs.gif" alt="What plugs into Radar around its core: AI coding tools, models, where your code lives, services and MCP servers, workflow steps, plugins, modules and other computers, each opening to its list" width="720"></p>

**It gets better, and shows you the proof.** Radar measures how every step goes. Before it changes how it works, it tries the change on real work first. It keeps only what does better, and shows you the numbers.

<p align="center"><img src="assets/docs/gifs/shadow.gif" alt="Radar's development workflow deciding beside its code on 14 pull request rounds: at the live limit of 3 rounds it agrees on all 14; moved to 2 it agrees on 10, each difference listed; at 4 it agrees on 12" width="720"></p>

Along the way, Radar learns how you work: your code, your decisions, how you like things done, and what your team and customers say. And it writes down every step on your machine, so you can always see what it did, what it cost and where your data went.

**For developers.** Radar runs your agents in **Claude Code**, **Codex**, **[pi](https://github.com/earendil-works/pi)** or **Grok Build**. Each can run on a subscription, an API key or a model you run yourself.

- A scheduler in plain code, with no AI in it, starts each task once the tasks it waits for are done.
- Each task works in its own copy of your repo, taken from a fixed pool and reused.
- Up to two reviewer agents, on different models, check the work before you see it. A third checks every problem they report.
- Radar follows each pull request through its checks and comments until you merge it.
- Radar is a small core plus modules, and you can take any module out.
- Every action an agent takes passes a guardrail in plain code first.
- You sign in to each MCP server once, in Radar, not once in every tool.

Apache 2.0, one runtime dependency, no telemetry.

[![CI](https://github.com/radar-agent/radar/actions/workflows/ci.yml/badge.svg)](https://github.com/radar-agent/radar/actions/workflows/ci.yml) [![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSE) ![Node 26 LTS](https://img.shields.io/badge/node-26%20LTS-brightgreen) ![TypeScript 7](https://img.shields.io/badge/TypeScript-7-blue) ![Runtime dependencies: 1](https://img.shields.io/badge/runtime%20deps-1%20(TypeBox)-brightgreen) ![No telemetry](https://img.shields.io/badge/telemetry-none-brightgreen)


## Quick start

You need four things:

- Node 26, the current LTS
- git
- [Herdr](https://herdr.dev), the terminal workspace Radar's tabs live in
- an agent CLI: [Claude Code](https://claude.com/claude-code), pi, Codex or Grok Build

The [quickstart](https://radar-agent.dev/docs/quickstart) has the steps for each.

```sh
npm install -g radar-agent   # or pnpm add -g radar-agent. The package is radar-agent; the command is radar
radar init      # checks your setup, then offers a 5-minute get-to-know-you (or skip straight to the demo)
radar demo      # a tiny project with a real bug
radar           # opens the workspace: watch an agent find the bug, fix it and hand back
```

The workspace opens with these tabs:

- **radar**, where you talk to Radar. Plan work, ask what it knows, or tell it how you like things done.
- **inbox**, with everything waiting on you.
- **conductor**, the part of Radar that starts tasks when they're ready.
- **logs**, with what every Radar process is doing.
- **web UI**, with a board, a blocker graph, your memory and rules, voices, repos and every record. You can edit them all, and they update live.

To install from source instead, run `git clone https://github.com/radar-agent/radar && cd radar && pnpm install && pnpm add -g link:$PWD`. If pnpm hasn't set up its global folder yet, run `pnpm setup` once first, then open a new terminal.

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

Then point it at your own code with `radar repo add ~/code/my-app`, and give it a task with `radar new "Add rate limiting" --repo my-app`. The [getting-started guide](docs/GETTING-STARTED.md) walks through it, including troubleshooting. [radar-agent.dev](https://radar-agent.dev/docs) has the guides, recipes, and the full command and config reference.

## How Radar compares with other agent tools

| Most agent tools | Radar |
|---|---|
| Leave the juggling to you: which task is next, what's blocked, what failed | Keeps a **work graph** of tasks with priorities and blockers. A queue in plain code starts what's ready and retries what fails. After three failed tries it parks the task for you, instead of looping. |
| Make a fresh copy of your repo, and reinstall its dependencies, for every task | Keeps a **fixed pool of checkouts** for each repo, and reuses them. Dependencies reinstall only when your lockfile changes. |
| Agree with you | Repeats back what you asked, and raises its **strongest concern once, with evidence**. Then it does it your way. It changes its mind when shown evidence, not when pushed, and a test checks that. |
| Forget everything when the chat ends | **Remembers** notes and beliefs, each with its evidence. When a fact goes stale, everything that depended on it is flagged. |
| Treat every passing remark as an order, or ignore what you said yesterday | Learns **rules from your edits**. It proposes one only when the evidence agrees, and **only you** can accept it. "Maybe we should…" stays a suggestion. |
| Tie you to one agent, model or machine | Runs on any of the harnesses above, on a subscription, an API key or a model you run. It works on **this machine or your others**, with the **same guardrails** on each. When one connection hits a usage limit, the work moves to the next. |
| Run background daemons you can't see | Runs everything in **named terminal tabs**. Close them, and nothing of Radar is running. |
| Come as one block you take or leave | Is a **small core plus modules**. Each module plugs in through named extension points, and you can take any one out with Radar still working. |
| Run one fixed pipeline | Lets you **design workflows** as graphs of steps: agents, scripts, Radar's own commands, MCP tools and questions for you. A workflow starts by hand, on a schedule, on an event or from a webhook. Radar measures each step and improves the workflow, within limits you set. |
| Spend model calls on bookkeeping | Does everything that doesn't need judgement **in plain code**: queueing, git, scheduling, retrieval, rendering and the guardrails. Agents start with about 1k tokens of context, built for their job. |

## Features

- **Tickets with blockers.** File work and say what blocks what. Radar starts each ticket when it's ready, best first. → [Architecture](docs/ARCHITECTURE.md#tickets-srctasksticketsts)
- **Parallel workers.** Each ticket gets an agent in its own tab, with its own checkout and its own git branch. The work comes back for your review, and it's never pushed unless you set that up. → [The checkout pool](docs/ARCHITECTURE.md#the-checkout-pool-srcpoolpoolts)
- **Roles.** Coders, researchers, writers, analysts, and a reviewer that checks work with fresh eyes. Each gets only the tools and context its job needs. → [defaults/roles](defaults/roles)
- **Any model, with fallback.** Each role runs on a list of configurations, best first. A configuration is a harness, a connection, a model and an effort. A connection is your subscription, an API key or a server you run. You switch on what can be used at each level, and cap spending per connection. When one connection hits a usage limit, the work moves to the next. → [Models](docs/MODELS.md)
- **A review gate.** Before you see a worker's code, it's reviewed, and every finding is verified. Only real correctness or security problems go back for another round. → [Architecture](docs/ARCHITECTURE.md#the-review-gate-srcreviewgatets)
- **Pull requests followed to merge, on GitHub, Forgejo or Gitea.** Radar takes its own PRs through failing checks, conflicts and review threads. Each PR has a switch for whether Radar spends on it. Or collect work on a local trunk (`radar trunk land`) and push it as one PR. Every push is a named command, and agents never `git push`. → [Architecture](docs/ARCHITECTURE.md#pull-requests-srcprs-srcforge)
- **Steer it while it runs.** `radar tell` reaches a running worker between steps. `radar peek` shows what it's doing. → [Architecture](docs/ARCHITECTURE.md#talking-to-a-running-worker-srcconductortellts)
- **Memory.** `radar search` finds what you know across notes, decisions, meetings and tickets. Agents get the few records relevant to their task. → [Vision: memory](docs/VISION.md#memory)
- **Workstreams and checkpoints.** Group work into workstreams, each with a goal, reserved workers and a level of autonomy. Autonomy goes from asking you about every batch to planning its own next work when it runs dry. You can hold any stream, or everything, with a reason. → [Autonomy](https://radar-agent.dev/docs/automation/autonomy)
- **Connected to where your work lives.** Slack, Intercom, Google, Linear and MCP servers feed what Radar knows, and let it act. For each action, you choose whether what other people will read goes out on its own or waits for your OK. Radar holds MCP servers and their sign-ins itself (`radar mcp login`). So every harness gets them, and switching harness never asks you to sign in again. → [Tools and services](https://radar-agent.dev/docs/integrations/tools-and-services)
- **Improves itself.** `radar eval scorecard` shows how each configuration did on your real work. Within the limits you set (`radar improve`), Radar tries a role's next configuration on some tasks. It applies what wins and tells you, with the numbers. It undoes a change that falls short. → [Radar improving itself](https://radar-agent.dev/docs/automation/improving)
- **Workflows you design.** Draw any process as a graph of steps. A step can be an agent's task, a script, a Radar command, an MCP tool, a question for you, or a branch on a rule. Start a workflow by hand, on a schedule, when something happens, or from a webhook. Begin from a starter (`radar flow starters`), and try a change on some runs before it goes live. → [Workflows](https://radar-agent.dev/docs/automation/flows)
- **Plugins.** Add skills, roles and workflow steps in Claude Code's plugin format, from a folder, a git repo or a marketplace. Radar checks what each one needs, and installs it for every harness. → [Plugins and skills](https://radar-agent.dev/docs/using-radar/plugins)
- **Your issue tracker.** A task's issue in Linear moves as the work moves. → [Issue trackers](https://radar-agent.dev/docs/integrations/issue-trackers)
- **The right model for each task.** Radar scores each task for kind, difficulty and size, and learns which model does which work well. Choosing by that starts in shadow, where Radar only records what it would have picked. → [Task profiles](https://radar-agent.dev/docs/automation/task-profiles)
- **Insights.** An event log of every change, and a ledger of every model request and tool call, on your machine. They show what each task cost, what an agent was refused, and what left your computer. → [Insights](https://radar-agent.dev/docs/insights)
- **Learning.** Edit what Radar wrote, and `radar sleep` turns your edits into proposed rules. `radar digest` shows what's waiting for you. → [Vision: rules](docs/VISION.md#rules)
- **Voices.** Writing profiles for you, your company or a character. Describe one, learn it from your old messages, or tune it by pasting back your edits. Then write with it: `radar write "…" --voice me`. → [Voices](docs/GETTING-STARTED.md#write-in-your-voice)
- **Styles.** One design-token file renders your documents and slide decks, so everything looks the same: `radar render plan.md --as slides`. → [Styles](docs/GETTING-STARTED.md#documents-and-decks-in-your-style)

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
  modules[Modules: services, workflows, plugins, trackers, …] -- extension points --> conductor
  modules -- rows and events --> db
```

- **A small core plus modules.** The core keeps the records, runs the queue and checks every tool call. Everything else is a module, such as connected services, workflows or issue trackers. Modules plug in through named extension points, and share information only through the database. You can take each one out. → [Core and modules](docs/ARCHITECTURE.md#core-and-modules)
- **One database** (Node's built-in SQLite) holds everything. Every change is an event in an append-only log.
- **The conductor is plain code.** It claims ready tickets as leases with a fencing token, and retries with backoff. After three failures it parks a ticket for you, instead of looping.
- **The context compiler** builds each agent's first prompt within a token budget. It uses the agent's role, your accepted rules for this repo, and what memory finds relevant.
- **The policy engine** decides every tool call, for every harness, before it runs. It allows no pushing, no copying repos, no writing outside the agent's checkout, and no touching Radar's config or your own setup.

The details are in [Architecture](docs/ARCHITECTURE.md), and the reasoning and research behind them in [Vision](docs/VISION.md).

## Safety and privacy

Agents run with your user's permissions. So Radar puts a policy engine in front of every tool call, from every tool, the shell included. It enforces these rules:

- No `git push`, no PR creation, and no data sent to outside services. Radar pushes branches itself, and only if you configure a push remote.
- Writes only in the agent's own checkout, temp dirs and Radar's documents. Not in your home, your other repos, a repo's `.git`, or Radar's app, config, rules or roles.
- Nothing that changes your setup, such as shell startup files, `~/.ssh`, git config, LaunchAgents or your agent tools' settings. And no reading `.env` files, credentials or private keys.
- On a pull request, only comments from people with standing in the repo become work.

It fails closed, and every denial is logged. It reads commands the way the shell will. But it's a guardrail, not a sandbox: code an agent writes and then runs isn't checked. Use your harness's sandbox too, when you can. [SECURITY.md](SECURITY.md) has the full model and its known gaps.

**Radar has no telemetry.** Your data stays in `~/.radar`. Once a day, Radar downloads public lists of AI models and their benchmark scores. Those requests carry nothing of yours. Agents talk only to the model provider you chose.

## What Radar doesn't do yet

- **The web UI is new.** It covers the board, the work graph, workstreams, inbox, workflows, plugins, models, machines, insights, memory, rules, voices, repos and every record. Richer views, like diffs and drag-and-drop, are on the [roadmap](docs/ROADMAP.md).
- **macOS first.** Linux should work, since the macOS-only touches are skipped, but it's less tested. Windows isn't supported.
- **Worker machines are new.** Other computers can run workers (`radar machine add`, `radar node run`). See section 8 of [Getting started](docs/GETTING-STARTED.md), or the Machines page. They've been tested between two Radar homes on one Mac, and live with a real agent. They haven't been tested across a real network of machines yet.
- **GitLab merge requests aren't followed yet.** Branches push to GitLab. Pull requests on GitHub, Forgejo and Gitea are followed.
- **Four harnesses so far.** Adding another is one adapter, mostly description ([docs/MODELS.md](docs/MODELS.md)). Agents that only speak ACP are next.
- **It doesn't merge or deploy for you.** It prepares the work and follows it through. No setting gives merging to Radar.

## Commands

| Command | What it does |
|---|---|
| `radar init` · `radar demo` · `radar doctor` | Set up and check, try a demo, diagnose problems |
| `radar` | Open the workspace: talk with Radar, your inbox, the conductor, the logs and the web UI |
| `radar ui` · `radar inbox` | The web UI (local only, token-protected), and everything waiting on you |
| `radar new` · `ready` · `list` · `show` · `status` | Tickets |
| `radar block <id> --by <id>` · `radar relate` | Blockers and links |
| `radar done <id> --handoff "…"` | Hand a ticket back (agents use this too) |
| `radar repo add` · `repo set` · `pool` · `land <id>` | Repos and their checkout pools, and landing local work on its trunk |
| `radar models` | Which models can be used, who runs what, keys and servers, spending caps, tests |
| `radar tell <id> "…"` · `peek <id>` | Message a running worker between its steps, and see what it's doing |
| `radar pr list` · `pr shepherd on\|off` · `pr round` | Pull requests Radar follows, and which ones it works on |
| `radar mcp` · `mcp login <name>` · `connect` | MCP servers and services, signed in once for every harness |
| `radar search` · `digest` · `sleep` | Memory and learning |
| `radar eval scorecard` · `improve` | How each configuration does on your work, and your limits on Radar improving how roles run |
| `radar write` · `voice …` · `render` | Writing, voices, documents and decks |
| `radar review` · `eval sycophancy` | Fresh-eyes review, and the pushback test |
| `radar get` · `create` · `patch` · `delete <resource>` | Every record, the same way (`radar schema` lists them) |
| `radar logs --follow` · `usage` | What every process is doing, and tokens and cost |

`radar help` has the full list. The [command reference](https://radar-agent.dev/docs/reference/cli) has every flag.

## Documentation

| Read | For |
|---|---|
| [radar-agent.dev](https://radar-agent.dev/docs) | The docs site: a quickstart for each harness, guides, recipes, and the command and config reference. Every page is also there as Markdown for agents: add `.md` to its address |
| [Getting started](docs/GETTING-STARTED.md) | Install, the demo, your first repo, voices and styles, troubleshooting |
| [Architecture](docs/ARCHITECTURE.md) | How Radar is built: the core, the modules, how information moves between them, and the invariants it keeps |
| [Models](docs/MODELS.md) | Harnesses, connections, models and effort: what can be used, who runs what, and how the lead chooses |
| [Vision](docs/VISION.md) | What Radar is for, where it's going, and the research behind each decision |
| [Roadmap](docs/ROADMAP.md) | What we're building next |
| [Security](SECURITY.md) | The threat model, and how to report a vulnerability |
| [Contributing](CONTRIBUTING.md) | Dev setup, a map of the project, and how to add a feature as a module, or a role, skill or harness |

## FAQ

**Does it cost anything?** Radar is free. Agents use the subscriptions you already have, or a provider account. `radar usage` shows tokens and cost per role.

- Claude, through Claude Code
- ChatGPT, through Codex, which also takes an OpenAI key or OpenRouter
- Cursor, through Grok Build, which also takes a Grok subscription
- any provider, or a model server you run, through pi

**How is it different from running Claude Code in a few worktrees?** You get a queue with blockers, and workers that start themselves. The pool never multiplies checkouts. Memory and learned rules reach every agent. And you get a reviewer, one set of guardrails, and logs of all of it.

**Will it change my code without asking?** Workers commit only to their own branch (`radar/` and a few words of the title), in their own checkout. Nothing is ever merged for you. If a repo is on GitHub and `gh` is logged in, a ticket that passes review becomes a pull request for you to merge. `radar repo set <repo> --land local` keeps a repo's work on your machine instead.

**Why Apache 2.0?** We want Radar adopted and forked freely, by companies and hobbyists alike, with no CLA. Apache 2.0 is as permissive as MIT. It also adds an explicit patent grant from every contributor, which matters for a project that takes contributions without a CLA. Radar's one runtime dependency is TypeBox (MIT), which describes its database contracts. The web UI's bundled libraries and fonts are listed with their licenses in `ui/THIRD-PARTY-NOTICES.txt`.

## Contributing

For questions and where to get help, see [SUPPORT.md](SUPPORT.md). Bug reports, ideas and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md). AI-assisted code is fine, as long as you understand and can explain every line you submit.

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE).
