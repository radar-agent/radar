---
name: landing
description: Where finished work goes. By default, a pull request; or landed locally on a trunk (a branch that collects work and goes out as one PR). Setting where a ticket, epic, repo or stream lands; the trunk commands and when each may push or rewrite. Use when the person wants work kept local or stacked, a trunk needs landing, rebasing or opening as a PR, or a ticket didn't land.
roles: [lead]
---
# Landing

By default a coding ticket's work is pushed and opens a PR once its review passes. Workers and the PR opener read the `land` setting, never the brief's prose, so say where work lands in the setting.

## Keep work local

When the person wants work built up locally and pushed only when it's all in:

- one ticket: `radar new … --base <trunk> --land local`;
- an epic: `--land local` on the epic (its tickets follow; give each the trunk as `--base`);
- a repo: `radar patch repo R --land local`;
- a workstream: `radar stream set <name> --land local --default-base <trunk>` (every ticket filed into it without `--base` starts from the trunk).

A local ticket is never pushed and opens no PR. It starts from the local trunk, passes review, and its worker lands it on the trunk at once (and fast-forwards the remote's trunk when the repo's trunk_push allows), unless its repo or stream says the person lands it (`land_by person`). One that doesn't apply goes back to its worker to rebase, twice. Only one that couldn't be landed comes to you, with why: `radar trunk land <id> [--push]` (or `radar land <id>`) cherry-picks its commits onto the trunk; a conflict changes nothing and names the files. `radar patch ticket <id> --land pr` turns one back into a PR.

## Trunks

Each verb says what moves; nothing else pushes.

- `radar trunk create <trunk> --repo R [--from <branch>]`, `radar trunk status <trunk>`.
- `radar trunk land-branch <branch> --onto <trunk>`: an old or restored branch with no live ticket.
- `radar trunk pull-fast-forward <trunk>`: someone else pushed it.
- `radar trunk push-fast-forward <trunk>`: only when the repo's trunk_push is fast-forward-after-land (otherwise ask the person); never rewrites.
- `radar trunk open-pr <trunk>`: its one PR into the base, followed like Radar's own.
- `radar trunk rebase-onto-base|push-rebased <trunk> --ask <id>`: rewrites, so only with an ask the person answered yes (its question names the trunk), unless the repo's trunk_push is rewrite-with-lease: then go ahead and tell them after.
- `radar trunk adopt <trunk> --from <branch> --ask <id>`: when rebase-onto-base stops at conflicts, a worker rebases the trunk on its own branch and resolves them; this makes that branch the trunk. A rewrite, so the same rule. Never hand the person a `git push` for it.
- `radar trunk assign <ticket> <trunk>`: that ticket's worker may land onto it and fast-forward it.

## Branches and bases

A ticket's branch is the repo's prefix plus a few words of its title: Radar's ids never go out, in branch names, commits, PRs or replies. It's created from the ticket's base (or the repo's). When fetching is on, the remote's copy of the base wins over a local branch of the same name, so to start from local-only commits, give the ticket a base name the remote doesn't have. Advisory review findings go into the next ticket that touches those files.
