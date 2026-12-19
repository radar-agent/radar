# Roadmap

What we want to build or improve next, grouped by where it moves Radar toward the [vision](VISION.md). What's built is in the [README](../README.md) and [Architecture](ARCHITECTURE.md). The plans linked below hold the design for each item.

## The work that matters most

- **Plugins and skills with their requirements** ([plans/plugins.md](plans/plugins.md)). A Radar plugin is a Claude Code plugin. What it needs beyond that format goes in `metadata.radar`: programs, platforms and runtimes, services, and harness abilities.
  - Radar says whether each skill can run here. It installs what's missing with your OK, and gives every harness one copy.
  - Team plugins come in from a git repo, or from a Claude Code or Codex marketplace.
  - Built: reading, checking, installing and running plugins. Also their sources, built-in plugins, plugins Radar drafts and releases, and pages and scopes ([Plugins and skills](https://radar-agent.dev/docs/using-radar/plugins)).
  - Next: what's in the plan's "Still to check".
- **Every piece can be taken out** ([plans/modules.md](plans/modules.md)). Radar is a small core plus modules. Each module reaches the rest only through the extension points it fills. `pnpm check:removable` takes each one out in turn.
  - Built: the contract, and every module listed in `src/cli/modules.ts`.
  - Next: seams in the conductor's loop and in a worker's run, so PRs, memory, workstreams and machines can move out as modules. The seams are these:
    - a run's phases, with the review gate and publish as hand-back stages
    - usage and small models as run hooks
    - machine placement
    - Herdr as one host
  - Then: each module's settings as a config section, and each module's own migrations.
  - Later: modules from packages.

- **A priorities note.** One ranked note of what matters this month, kept by you and the lead. The lead triages proposals and follow-ups against it. Its briefing leads with it.
- **Standing rulings for recurring calls.** The lead keeps bringing you some kinds of call, such as closing superseded PRs, or which PRs get workers by default. It proposes a ruling for each kind. Once you accept it, the lead stops asking.
- **Capacity rules.** When there's more work than workers, these say where workers go by default. They cover which PRs Radar shepherds, and how much a workstream can borrow.
- **Per-stream token budgets** ([plans/insights.md](plans/insights.md)). A stream past its budget is held or warned, like a connection past its cap.
- **Everything you say and do reaches Radar** ([plans/driving.md](plans/driving.md)).
  - A comment on a ticket goes to Radar, which checks it against where the work stands.
  - Radar passes on to the worker only what makes sense now, with the context to act on it.
  - What you change yourself in the UI or CLI reaches Radar too. So Radar never refiles what you cancelled.
- **Record-only before Radar acts on its own** ([plans/driving.md](plans/driving.md)). A stream raised to plan or drive first records what it would have filed. You turn that off once it looks right.
- **A watchdog for drift** ([plans/driving.md](plans/driving.md)). A cheap check per stream of whether the work is still moving toward the stream's goal and milestone. It looks past whether the processes are alive.

## Agents, models and machines

- **Usage limits before they're hit** ([plans/mobile.md](plans/mobile.md)).
  - Radar polls each connection's rate-limit windows.
  - Work falls through before a run fails.
  - The Models page and the lead's briefing show the fullest window.
- **The long tail of agents** ([plans/machines.md](plans/machines.md)).
  - One data-driven adapter for agents whose hooks follow Claude Code's shape. Copilot CLI and Factory Droid come first, then Qwen Code, Kimi, Kiro, Crush and Goose.
  - Native adapters for OpenCode and Antigravity CLI.
  - A generic ACP adapter for the rest.
  - An agent without a hard veto shows a warning wherever it's chosen for a role that changes things.
- **Matching work to the configuration that can do it** ([plans/matching.md](plans/matching.md)).
  - Every ticket gets a kind, a difficulty and a size, each on a scale of 1 to 100.
  - Every configuration gets an ability and a horizon for each kind. Both start from public benchmarks and are learned from its own runs.
  - Radar picks the cheapest configuration that clears the floor for the work's stakes.
  - When none does, Radar reduces the work to research and then a spec, or splits it. It does this recursively, with stop rules.
- **Small models that pay their way** ([plans/small-models.md](plans/small-models.md)).
  - Built: planning by a frontier model, code checks before review, and moving early.
  - Next: retries on the small model's own tokens, and a shorter prompt for small models.
  - Next: the frontier cost each configuration causes.
- **Codex, further.** Two Codex workers at once on its shared daemon. If `codex exec` falls short, its app-server, which gives rate limits up front and `turn/steer`.
- **More of Radar's commands as tools** ([plans/tools.md](plans/tools.md)).
  - Built: seven commands are typed tools (`mcp__radar__*`), in the tools module. They work on Claude Code, Codex and pi.
  - Next: `get`, `pr edit`, `deps` and `handoff`.
  - Each tool is still judged as its command.
- **Plain settings for agents.** A place for values an agent needs that aren't secrets, such as a region or a site. Then the vault holds only secrets, and its leak check never flags a hostname.
- **Worker machines across a real network.**
  - First, the written list of failures, run between two real computers. It includes a private-registry install on the node.
  - Then Python indexes and private git dependencies through the hub.
- **Provisioning machines** on Proxmox, optional. Any machine that runs Node, git and an agent can already be a node.

## Forges

- **GitLab** merge requests behind the forge interface, followed like GitHub's, Forgejo's and Gitea's.
- **Re-running Forgejo Actions** when a check fails for reasons outside the change. It's written, but not yet tried on a real runner.

## Radar improving itself

([plans/evals.md](plans/evals.md))

Built, as the evals module:

- **The scorecard** (`radar eval scorecard`).
- **A/B experiments on real work** (`radar improve`). Some of a role's tickets run on a challenger configuration. What wins goes first in the role's list. Radar tells you what it gained and how to undo it. Experiments stay inside your level, pins and exploration budget.

Next:

- **Experiments, further.**
  - Downstream cost (rounds) in the win rule.
  - A failed challenger run costs its ticket no attempt.
  - Candidates beyond a role's own list.
- **A retro from sessions.** A job reads recent lead and worker sessions and files what it finds as proposals. The scorecard counts friction per role and configuration: failed `radar` commands, raw database reads and sleep loops.
- **Benchmarks on your own work.** Suites built from tickets Radar landed and PRs you merged. Each suite runs several times on each of several configurations, graded by the work's own tests. It runs inside the pool and is never pushed. It measures success, completeness, reliability, cost, tokens and speed, with error bars.
- **Choosing with limits, the frontier and weights.**
  - First, floors and ceilings you set.
  - Then, the configurations nothing beats on every measure.
  - Then, sliders per role for what you care about most.
- **Honing roles and skills from their evidence.** Radar tries changes to a role on held-out replays, then on real work. A change can touch the role's prompt, tools, skills, configurations or memory. Radar keeps what wins and reports each change. Later, new roles for kinds of work no role does well.
- **More step-back triggers.**
  - A round that reverts lines the previous round wrote (A → B → A).
  - Spend on a ticket past twice the median for its kind and size.
- **A research check for weak configurations.** Research from a small or local model gets a cheap check by a stronger one before it reaches the lead. Does each quote support its verdict? Is every "unknown" marked as one?

## Services

([plans/services.md](plans/services.md))

- **MCP on every harness.**
  - Built for Claude Code, Codex and pi.
  - `radar mcp login <name>` signs Radar in once. The tokens live and renew in its vault.
  - Codex and pi reach a hosted server through `radar mcp-proxy`.
  - pi gets its servers through Radar's own extension.
  - Still to come: Grok Build, presets as data, and a Sign in button in the web UI.
- **Slack, both ways, with the first writes** ([plans/inbound.md](plans/inbound.md)).
  - You drive Radar from a DM.
  - Other people's requests reach Radar for it to weigh.
  - Asks, ready PRs and escalations come to you as messages.
  - Replies and channel posts go through approvals.
- **Intercom and the customer loop** ([plans/inbound.md](plans/inbound.md)).
  - Radar reads customer conversations and triages them into commitments and cases.
  - It researches each case in Datadog, the code and Linear. Then it files, fixes, ships and closes it out.
  - It drafts replies for you to send.
- **Subscriptions.** Rules like "when X happens, do Y", across services, with an editor in the web UI.
- **A GitHub module** wrapping the PR follower. Its powers become grants.
- **Gmail**, read-only, if commitments made by email turn out to matter.

## Seeing the work

([plans/insights.md](plans/insights.md))

- **The usage ledger past 90 days.** A daily roll-up, so Insights reaches back further than the raw rows are kept.
- **The work graph's side panel.** Each run's usage and actions, beside the ticket it was for.
- **The ticket's phases** in Insights' timing ring: queued, setup, agent, review, rounds, and waiting on you.
- **Richer views.** Diffs in the web UI, and moving work by drag and drop.

## Radar on your phone

([plans/mobile.md](plans/mobile.md))

- A phone layout of the web UI, installable as an app. You talk with the lead, answer the inbox and follow the work.
- Pairing by QR code, with a revocable device token and a pinned certificate.
- Pushes through Web Push, only when something needs you, and silent while you're at the desk.
- Decisions bound to one item and its version, so a stale notification can't decide what has changed.
- `radar notify`, `radar ask --wait` and progress rows for workers and scripts.
- Later, native: Live Activities, a widget, a watch complication.

## Getting Radar

- **Packages.** A Homebrew tap beside the npm package. Single-file binaries once Node's single-executable support is stable.
- **Without Herdr.** tmux and zellij as launchers.
- **Linux, tested** as well as macOS.
- **Import and export.** Tickets to and from markdown or JSONL, and from Linear or GitHub issues with their dependency links.
