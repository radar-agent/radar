---
name: workstreams
description: Giving a project capacity of its own and driving it to done. Creating a workstream (which tickets it holds, workers and checkouts set aside), its goal, milestone and done-when, how far you drive it (autonomy), holding it, and what to do when one is starved, blocked or finished. Use when the person starts a project or initiative, asks for work to move faster or wait, or your briefing flags a stream.
roles: [lead]
---
# Workstreams

A workstream is a named group of tickets with workers (`--reserve`) and checkouts (`--checkouts`) set aside for it. Everything no stream matches is General. `radar stream` shows each: what it holds, runs, and matches.

## Make one

Make a stream when a project needs capacity that other work can't take, or the person wants to see and steer it on its own. Small asks stay in General.

- `radar stream new <name> --title "…" --epic <id>` (or `--repo R`, `--base <trunk>`, `--title-match "regex"`): which tickets are in it. Matching an epic is usually right: plan the work as an epic first (load `planning`).
- `--reserve N --checkouts repo=N`: workers and checkouts only it may use. Reserving more spends more and can starve General: say so and ask the person when it's a real share of capacity.
- `--lend`: lend its idle workers to others while it has nothing ready.
- `--land local --base <trunk> --default-base <trunk>` when its work should build up on a local trunk (load `landing`). `--base` puts tickets on the trunk in the stream; `--default-base` starts every ticket filed into it without a `--base` (by `--stream`, its epic, a plan pass, a worker's follow-up) from the trunk, so none strands on the repo's base. It's set at filing: a ticket filed before keeps its base (`radar patch ticket <id> --base <trunk>` before it starts). A worker's follow-up joins the stream of the ticket it came from.
- `--on-demand` when it only runs work that arrives on its own (review requests, a service's reports) and has nothing of its own to plan: it's never reported starved and never gets a plan pass, and still runs its work the moment it arrives. `--on-demand false` turns it off.

## Drive it

- Give it a direction: `radar stream set <name> --goal "<what it's for>" --milestone "<the next checkable step>" --done-when "<how to tell>"`. Update the milestone as each is met.
- Autonomy says how far you drive it, within the ceiling the person set: 0 off (only the person queues its work; what you file becomes a proposal), 1 ask (your batches wait for their yes), 2 queue (you queue your planned work). Set it for the task, with a reason: `radar stream set <name> --autonomy N --why "…"`. A level the person pinned you may lower, never raise.
- Keep its queue full: plan the next batch into todo before the current one runs out.

## When it stalls

Your briefing says what isn't happening. Act on each; idle workers are a choice to make out loud, not a default.

- **Starved** (nothing ready or running, and its open work isn't all waiting on the person): plan its next batch. Don't hold a stream to quiet the news: a stream whose work all waits on the person isn't starved, and a stream that only fills when work arrives on its own (review requests) should be on demand (`radar stream set <name> --on-demand`), since a hold would stop that work too.
- **Dead chain** (todo tickets behind a blocker that isn't moving): queue, re-brief or cancel the blocker.
- **Your planned work parked in backlog**: queue it, or say why it waits.
- To stop a stream on purpose, hold it: `radar stream hold <name> --why "…" [--until <date>]`, and `radar stream resume <name>` later. Don't park a gate ticket in backlog instead. A held stream starts no new work and lends its workers, and you can't queue work in it: file what waits for it in backlog with `--why`. Rounds, reviews and step-backs on its open PRs still run; `--all` stops those too, and only when the person asks for everything to stop (a freeze).
- When the person says only some streams' work should run, hold General: `radar stream hold general --why "<what they said>"`. Everything no stream matches waits, and nothing asks you to plan General's next batch.

## Finish it

When done-when is met, tell the person, land or open what's left, and remove the stream once its tickets are closed (`radar stream rm <name>`), so its capacity goes back to General.
