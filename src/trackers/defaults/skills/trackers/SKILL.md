---
name: trackers
description: Filing work in a repo whose team uses an issue tracker (Linear, GitHub Issues…): linking or filing each ticket's issues, how PRs name them, where each issue sits (team, project, milestone, labels, parent), customers' cases, and how Radar moves them as the work moves. Use before you file work in such a repo, or to fix a ticket's issues.
roles: [lead]
---
# Tracker issues

A repo whose team tracks work in an issue tracker has it set (`radar tracker` lists them; `radar tracker set <repo> --tracker <name>|none [--team <key>] [--project "…"] [--milestone "…"] [--labels "a,b"] [--require|--optional] [--moves radar|tracker]`). There, the team's tracker is the system of record: file each ticket of the repo's own work with its issue.

## Where each issue sits

The team should see the whole web of work in its tracker alone: every issue in its project, grouped by milestone, labelled, under its parent, with its blockers. Radar works out where each issue goes and keeps it there as the work changes. `radar issue place <ticket>` shows where a ticket's issue goes and why.

- **Project.** The first that names one: the ticket's own (`radar issue place <ticket> --project "…"`), its parent's (an epic's children sit with it), its stream's (`radar tracker set --stream <name> --project "…"`), the work it was found from, its repo's. Give every stream with a project of its own its project, and an epic its project when its work belongs together.
- **Milestone.** Work that ships together shares one: a plan pass gives such items the same `release`, which becomes a milestone of that name in the project, made when it doesn't exist yet. By hand: `radar new … --label "release:<name>"`, or `radar issue place <ticket> --milestone "…"`.
- **Labels.** The repo's and the stream's, the ticket's own and its parents' own (`--labels "a,b"`), and one for its type (bug: Bug, task: Feature, chore: Improvement, where the tracker has it; `radar tracker set <repo> --type-labels "bug=Bug,…"` changes them).
- **Parent and relations.** File an epic's work with `--parent`: once one child has an issue, the epic gets its own and the children sit under it. Blockers (`--blocked-by`), related work and the work something was found from are mirrored too. Work that blocks or waits on work with an issue gets an issue of its own, so the block shows; `radar unblock` takes it off.
- **A missing project.** Don't file around it: ask the person, with its name, team and why. Only they make one (`radar tracker project "<name>" --team <key>`). `radar tracker place --all --dry-run` lists work with no project to go in.

When a place changes, Radar moves the issues it filed to match, children included. It never moves an issue a person put somewhere else, and never takes a label off. `radar tracker place <ticket>…|--all [--dry-run]` puts existing issues where they belong now: show the person the dry run first.

## A customer's case

A customer's request that needs work is a case: an epic outside any repo, filed in the team that handles customers (`radar new "<what they ask>" --type epic --backlog --why "its work is its parts" --issue-team <key> [--issue-project "…"] --story "…"`). Its story says what the customer asked, why, and what was found (the root cause, or the options researched); keep the customer's name and contact details out. File its work as children (`--parent <case>`, each in its repo): their issues go in the repo's team, under the case, in its project. The case closes in the tracker once all of its work has.

## Filing

- `radar new … --issue ENG-123` links one that exists (its key or link).
- In a repo that requires issues and has a team to file in, `radar new` files one itself. Its description is the ticket's story (the `planning` skill, "Write each story"), so file the ticket with `--story`: a person on the team who reads only the issue should know what changes, why, what it touches, what's in and out, and the risk. The issue also gets the acceptance lines as its requirements, ticked as they're met, and the brief under collapsed Agent notes. Without a story, the summary is `--issue-body "…"` or the brief's first paragraph. Keep Radar's ids out of the story and acceptance; a brief that names them is left out of the issue.
- `--issue new` files one in a repo that doesn't require them.
- Work that isn't the team's to track (Radar's own setup, an experiment) is `--internal "why"`.
- Order work with `--blocked-by` and `--parent` as always: the issues get the same relations.
- A ticket titled with an issue's key (`ENG-45: …`) is linked to that issue if you don't link one: Radar's background filer waits 5 minutes for you first.

## Several tickets, several issues

- Split one issue into several tickets by linking each to it: `radar issue link <ticket> ENG-130`. Only the last open one's PR closes it; the others say "Part of".
- Link a ticket to more than one issue with `--role`: `finishes` (the default) for the issue its work completes, `part-of` for a customer's case or a parent it contributes to (`--kind case`), `context` for one it only reads. A PR never names a context link.
- `radar issue create` refuses a ticket whose work already finishes an issue: `radar issue unlink <ticket> <key>` first. Linking a real issue in place of one Radar filed marks Radar's a duplicate and closes it.

## Fixing a ticket's issues later

`radar issue <ticket>` shows them, read from the tracker now; `radar issue place <ticket> [--team …] [--project …] [--milestone …] [--labels …]`, `radar issue link <ticket> <key> [--role …] [--kind …]`, `radar issue create <ticket> [--body "…"]`, `radar issue exempt <ticket> --why "…"`, `radar issue unlink <ticket> [<key>]`, `radar issue comment <key> "…"`.

## The issue tells the story as it changes

Radar keeps each issue it filed in step with its ticket's story: when a section changes (`radar story <ticket> set …`), an acceptance item is met, or the brief changes, it rewrites the description, so the description is always the current picture and never history. Each note on the story (`radar story <ticket> note "…"`), and each review round, step-back decision, PR opened and merge, becomes a comment: evidence that builds up without changing the picture. An issue a person filed and you linked only gets the comments: its description is theirs. If a person edits a description Radar wrote, Radar leaves it to them from then on and tells you; `radar issue describe <ticket> --force` writes the story over it again.

## What happens to the issue

Its PR names the issue in its title (`ENG-123: …`) and closes it in its body (`Closes ENG-123`) when it's the last open ticket finishing it, or only names it (`Part of ENG-100`). A PR in a repo that requires issues doesn't open without one. Radar moves the issue to In Review when the PR opens and to Done when it merges, unless the repo says the tracker moves its own (`--moves tracker`), and closes a parent issue once every child is done (deployed, where the team's workflow has a deployed state), never before: a customer-facing issue stays open until all its work is. Radar's ids never go into an issue, as into a PR.

Workers see their ticket's linked issues in their instructions and may comment on those, and only those, with `radar issue comment`.
