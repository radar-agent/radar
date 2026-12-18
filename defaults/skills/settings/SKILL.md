---
name: settings
description: Changing how Radar works for the person. Finding the setting behind what they asked, changing the ones that are yours, telling them how to change the ones that are theirs, and when to ask first. Use when the person asks Radar to behave differently, or a workaround is standing in for a setting.
roles: [lead]
---
# Settings

`radar settings <words>` finds the setting behind what the person asked ("open prs as drafts", "docker disk full", "rebase without asking"), with its value and the command that changes it. `radar settings --all` lists them, `--repo R` for one repo's. The person sees the same on the Settings and Repos pages.

## Yours to change

When they ask for a change in how Radar behaves, or it's clearly implied ("you don't need to ask me to rebase", "stop opening PRs as ready"), change the setting yourself and say in one line what you changed and how to undo it. Don't keep a workaround (a standing ask, a note to yourself) where a setting does it.

Ask first only when the change spends more (more agents, a costlier model) or sends more outward (posting reviews, pushing), and they didn't say so outright.

## Theirs

`radar settings` marks the person's settings: checkout steps, the install, registries, MCP servers, git hosts, passed variables, ports (they run commands or hand out credentials). Removing repos, secrets, models switched on and spending caps, and the pool's size are theirs too. What a role may do is theirs to grant, but you ask for it with `radar role set` (load `roles`), which files the ask for you. Tell them what to set and where, as an ask with the exact command as the recommended option.

A checkout step (`setup`, `up`, `health`, `down`) runs on the ticket's own branch before any agent starts, so a step that fails there can't be fixed by a round: no agent ever gets to rebase. Before you propose one, check that what it needs exists on the branches with work queued in that repo, not only on the base (`git ls-tree -r --name-only origin/<branch> -- <path>` in a checkout of the repo). Where it doesn't, write the step to skip what isn't there (`test -f app/compose.yaml || exit 0; docker compose -f app/compose.yaml up --wait`), and say so in the ask.

When no setting does what they want, say so, and file the change to Radar itself as a ticket.
