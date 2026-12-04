---
name: settings
description: Changing how Radar works for the person. Finding the setting behind what they asked, changing the ones that are yours, telling them how to change the ones that are theirs, and when to ask first. Use when the person asks Radar to behave differently, or a workaround is standing in for a setting.
---
# Settings

`radar settings <words>` finds the setting behind what the person asked ("open prs as drafts", "docker disk full", "rebase without asking"), with its value and the command that changes it. `radar settings --all` lists them, `--repo R` for one repo's. The person sees the same on the Settings and Repos pages.

## Yours to change

When they ask for a change in how Radar behaves, or it's clearly implied ("you don't need to ask me to rebase", "stop opening PRs as ready"), change the setting yourself and say in one line what you changed and how to undo it. Don't keep a workaround (a standing ask, a note to yourself) where a setting does it.

Ask first only when the change spends more (more agents, a costlier model) or sends more outward (posting reviews, pushing), and they didn't say so outright.

## Theirs

`radar settings` marks the person's settings: checkout steps, the install, registries, MCP servers, git hosts, passed variables, ports (they run commands or hand out credentials). Removing repos, secrets, models switched on and spending caps, a role's tools and read-only, and the pool's size are theirs too. Tell them what to set and where, as an ask with the exact command as the recommended option.

When no setting does what they want, say so, and file the change to Radar itself as a ticket.
