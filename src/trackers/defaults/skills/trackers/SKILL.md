---
name: trackers
description: Filing work in a repo whose team uses an issue tracker (Linear, GitHub Issues…): linking or filing each ticket's issues, how PRs name them, where a stream's issues go, and how Radar moves them as the work moves. Use before you file work in such a repo, or to fix a ticket's issues.
roles: [lead]
---
# Tracker issues

A repo whose team tracks work in an issue tracker has it set (`radar tracker` lists them; `radar tracker set <repo> --tracker <name>|none [--team <key>] [--project "…"] [--milestone "…"] [--labels "a,b"] [--require|--optional] [--moves radar|tracker]`). There, the team's tracker is the system of record: file each ticket of the repo's own work with its issue.

A stream whose work belongs to a project of its own says where its issues go: `radar tracker set --stream <name> [--project "…"] [--milestone "…"] [--labels "a,b"]`. Its project and milestone win over the repo's; its labels go beside the repo's.

## Filing

- `radar new … --issue ENG-123` links one that exists (its key or link).
- In a repo that requires issues and has a team to file in, `radar new` files one itself. Give `--issue-body "…"`: two or three sentences for a person on the team, saying what changes and why. Without it, the summary is the brief's first paragraph. The issue also gets the acceptance lines as a checklist and the brief under collapsed Agent notes. Keep Radar's ids out of the summary and acceptance; a brief that names them is left out of the issue.
- `--issue new` files one in a repo that doesn't require them.
- Work that isn't the team's to track (Radar's own setup, an experiment) is `--internal "why"`.
- Order work with `--blocked-by` and `--parent` as always: the issues get the same relations.
- A ticket titled with an issue's key (`ENG-45: …`) is linked to that issue if you don't link one: Radar's background filer waits 5 minutes for you first.

## Several tickets, several issues

- Split one issue into several tickets by linking each to it: `radar issue link <ticket> ENG-130`. Only the last open one's PR closes it; the others say "Part of".
- Link a ticket to more than one issue with `--role`: `finishes` (the default) for the issue its work completes, `part-of` for a customer's case or a parent it contributes to (`--kind case`), `context` for one it only reads. A PR never names a context link.
- `radar issue create` refuses a ticket whose work already finishes an issue: `radar issue unlink <ticket> <key>` first. Linking a real issue in place of one Radar filed marks Radar's a duplicate and closes it.

## Fixing a ticket's issues later

`radar issue <ticket>` shows them, read from the tracker now; `radar issue link <ticket> <key> [--role …] [--kind …]`, `radar issue create <ticket> [--body "…"]`, `radar issue exempt <ticket> --why "…"`, `radar issue unlink <ticket> [<key>]`, `radar issue comment <key> "…"`.

## What happens to the issue

Its PR names the issue in its title (`ENG-123: …`) and closes it in its body (`Closes ENG-123`) when it's the last open ticket finishing it, or only names it (`Part of ENG-100`). A PR in a repo that requires issues doesn't open without one. Radar moves the issue to In Review when the PR opens and to Done when it merges, unless the repo says the tracker moves its own (`--moves tracker`), and closes a parent issue once every child is done (deployed, where the team's workflow has a deployed state), never before: a customer-facing issue stays open until all its work is. Radar's ids never go into an issue, as into a PR.

Workers see their ticket's linked issues in their instructions and may comment on those, and only those, with `radar issue comment`.
