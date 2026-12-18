# Roadmap

What we want to build or improve next, grouped by where it moves Radar toward the [vision](VISION.md). What's built is in the [README](../README.md) and [Architecture](ARCHITECTURE.md). The plans linked below hold the design for each item.

## The work that matters most

- **Plugins and skills with their requirements.** Built: reading, checking, installing and running plugins, their sources, built-in plugins, plugins Radar drafts and releases, pages and scopes ([Plugins and skills](https://radar-agent.dev/docs/using-radar/plugins)). Next is in the plan's "Still to check". A Radar plugin is a Claude Code plugin; what it needs that the format doesn't cover (programs, platforms and runtimes, services, harness abilities) goes in `metadata.radar`. Radar says whether each skill can run here, installs what's missing with your OK, and gives every harness one copy. Team plugins come in from a git repo or a Claude Code or Codex marketplace ([plans/plugins.md](plans/plugins.md)).
- **Every piece can be taken out.** Radar is a small core plus modules, each reaching the rest only through extension points it fills, and `pnpm check:removable` takes each out in turn. Built: the contract and ten modules (invariants, services, ingest, evals, tools, workflows, flows, plugins, trackers, fit). Next: seams in the conductor's loop and a worker's run (its phases, the review gate and publish as hand-back stages, usage and small models as run hooks, machine placement, Herdr as one host), so PRs, memory, workstreams and machines can move out as modules; then each module's settings as a config section, each module's own migrations, and later modules from packages ([plans/modules.md](plans/modules.md)).

- **A priorities note.** One ranked note of what matters this month, kept by you and the lead. The lead triages proposals and follow-ups against it, and its briefing leads with it.
- **Standing rulings for recurring calls.** The lead proposes a ruling for each kind of call it keeps bringing you (closing superseded PRs, which PRs get workers by default), and once you accept it, it stops asking.
- **Capacity rules.** Where workers go by default when there's more work than workers: which PRs Radar shepherds, and how much a workstream may borrow.
- **Per-stream token budgets**, held or warned like a connection's cap ([plans/insights.md](plans/insights.md)).
- **Everything you say and do reaches Radar.** A comment on a ticket goes to Radar, which checks it against where the work stands and passes on to the worker only what makes sense now, with the context to act on it; what you change yourself in the UI or CLI reaches Radar too, so it never refiles what you cancelled ([plans/driving.md](plans/driving.md)).
- **Record-only before Radar acts on its own.** A stream raised to plan or drive first records what it would have filed, and you turn that off once it looks right ([plans/driving.md](plans/driving.md)).
- **A watchdog for drift.** A cheap per-stream check of whether the work is still moving toward the stream's goal and milestone, not only whether processes are alive ([plans/driving.md](plans/driving.md)).

## Agents, models and machines

- **Usage limits before they're hit.** Each connection's rate-limit windows polled, and work falling through before a run fails; the fullest window on the Models page and in the lead's briefing ([plans/mobile.md](plans/mobile.md)).
- **The long tail of agents.** One data-driven adapter for agents whose hooks follow Claude Code's shape (Copilot CLI and Factory Droid first, then Qwen Code, Kimi, Kiro, Crush, Goose), native adapters for OpenCode and Antigravity CLI, and a generic ACP adapter for the rest. One without a hard veto is shown with a warning wherever it's chosen for a role that changes things ([plans/machines.md](plans/machines.md)).
- **Matching work to the configuration that can do it.** Every ticket gets a kind, a difficulty and a size on 1–100 scales. Every configuration gets an ability and a horizon per kind, starting from public benchmarks and learned from its own runs. Radar picks the cheapest configuration that clears the floor for the work's stakes. When none does, it reduces the work (research, then a spec) or splits it, recursively, with stop rules ([plans/matching.md](plans/matching.md)).
- **Small models that pay their way** ([plans/small-models.md](plans/small-models.md)): built, planning by a frontier model, code checks before review and moving early; next, retries on the small model's own tokens, a shorter prompt for small models, and the frontier cost each configuration causes.
- **Codex, further.** Two Codex workers at once on its shared daemon, and its app-server (rate limits up front, `turn/steer`) if `codex exec` falls short.
- **More of Radar's commands as tools.** Seven commands are typed tools today (the tools module, `mcp__radar__*`, on Claude Code, Codex and pi); `get`, `pr edit`, `deps` and `handoff` next, each still judged as its command ([plans/tools.md](plans/tools.md)).
- **Plain settings for agents.** A place for values an agent needs that aren't secrets (a region, a site), so the vault holds only secrets and its leak check never flags a hostname.
- **Worker machines across a real network.** The written list of failures run between two real computers, including a private-registry install on the node; then Python indexes and private git dependencies through the hub.
- **Provisioning machines** on Proxmox, optional: any machine that runs Node, git and an agent can already be a node.

## Forges

- **GitLab** merge requests behind the forge interface, followed like GitHub's, Forgejo's and Gitea's.
- **Re-running Forgejo Actions** when a check fails for reasons outside the change: written, not yet tried on a real runner.

## Radar improving itself

([plans/evals.md](plans/evals.md))

Built, as the evals module: the scorecard (`radar eval scorecard`), and A/B experiments on real work (`radar improve`): a share of a role's tickets runs on a challenger configuration, what wins goes first in the role's list, and Radar tells you what it gained and how to undo it, inside your level, pins and exploration budget. Next:

- **Experiments, further.** Downstream cost (rounds) in the win rule, a failed challenger run costing its ticket no attempt, and candidates beyond a role's own list.
- **A retro from sessions.** A job that reads recent lead and worker sessions and files what it finds as proposals, with friction (failed `radar` commands, raw database reads, sleep loops) counted per role and configuration on the scorecard.
- **Benchmarks on your own work.** Suites built from tickets Radar landed and PRs you merged, run on several configurations, several times each, graded by the work's own tests, inside the pool and never pushed. Success, completeness, reliability, cost, tokens and speed, with error bars.
- **Choosing with limits, the frontier and weights.** Floors and ceilings you set first, then the configurations nothing beats on every measure, then sliders per role for what you care about most.
- **Honing roles and skills from their evidence.** Radar tries changes to a role (its prompt, tools, skills, configurations or memory) on held-out replays, then on real work, and keeps what wins, reporting each change. Later, new roles for kinds of work no role does well.
- **More step-back triggers.** A round that reverts lines the previous round wrote (A → B → A), and spend on a ticket past twice the median for its kind and size.
- **A research check for weak configurations.** Research from a small or local model gets a cheap check by a stronger one before it reaches the lead: does each quote support its verdict, and is every "unknown" marked as one.

## Services

([plans/services.md](plans/services.md))

- **MCP on every harness.** Built for Claude Code, Codex and pi: `radar mcp login <name>` signs Radar in once, the tokens live and renew in its vault, Codex and pi reach a hosted server through `radar mcp-proxy`, and pi gets its servers through Radar's own extension. Still to come: Grok Build, presets as data, and a Sign in button in the web UI.
- **Slack, both ways, with the first writes** ([plans/inbound.md](plans/inbound.md)): you drive Radar from a DM; other people's requests reach it to weigh; asks, ready PRs and escalations come to you as messages; replies and channel posts through approvals.
- **Intercom and the customer loop** ([plans/inbound.md](plans/inbound.md)): customer conversations read and triaged into commitments and cases; each case researched (Datadog, the code, Linear), filed, fixed, shipped and closed out, with replies drafted for you to send.
- **Subscriptions**: "when X happens, do Y", across services, with an editor in the web UI.
- **A GitHub module** wrapping the PR follower, its powers becoming grants.
- **Gmail**, read-only, if commitments made by email turn out to matter.

## Seeing the work

([plans/insights.md](plans/insights.md))

- **The usage ledger past 90 days**: a daily roll-up, so Insights reaches back further than the raw rows are kept.
- **The work graph's side panel**: each run's usage and actions, beside the ticket it was for.
- **The ticket's phases** (queued, setup, agent, review, rounds, waiting on you) in Insights' timing ring.
- **Richer views**: diffs in the web UI, and moving work by drag and drop.

## Radar on your phone

([plans/mobile.md](plans/mobile.md))

- A phone layout of the web UI, installable as an app: talk with the lead, answer the inbox, follow the work.
- Pairing by QR code, with a revocable device token and a pinned certificate.
- Pushes through Web Push, only when something needs you, silent while you're at the desk.
- Decisions bound to one item and its version, so a stale notification can't decide what has changed.
- `radar notify`, `radar ask --wait` and progress rows for workers and scripts.
- Later, native: Live Activities, a widget, a watch complication.

## Getting Radar

- **Packages**: a Homebrew tap beside the npm package; single-file binaries once Node's single-executable support is stable.
- **Without Herdr**: tmux and zellij as launchers.
- **Linux, tested** as well as macOS.
- **Import and export**: tickets to and from markdown or JSONL, and from Linear or GitHub issues with their dependency links.
