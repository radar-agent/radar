---
name: trackers
description: Filing work in a repo whose team uses an issue tracker (Linear, GitHub Issues…): linking or filing each ticket's issue, how PRs name it, and how Radar moves it as the work moves. Use before you file work in such a repo, or to fix a ticket's issue.
roles: [lead]
---
# Tracker issues

A repo whose team tracks work in an issue tracker has it set (`radar tracker` lists them; `radar tracker set <repo> --tracker <name>|none [--team <key>] [--project "…"] [--milestone "…"] [--require|--optional]`). There, the team's tracker is the system of record: file each ticket of the repo's own work with its issue.

## Filing

- `radar new … --issue ENG-123` links one that exists (its key or link).
- In a repo that requires issues and has a team to file in, `radar new` files one itself: the title, and the brief as its description, so write the brief without Radar's ids, or give `--issue-body "…"`. `--issue new` files one in a repo that doesn't require them.
- Work that isn't the team's to track (Radar's own setup, an experiment) is `--internal "why"`.
- Order work with `--blocked-by` and `--parent` as always: the issues get the same relations.

## Fixing a ticket's issue later

`radar issue <ticket>` shows it; `radar issue link <ticket> <key>`, `radar issue create <ticket> [--body "…"]`, `radar issue exempt <ticket> --why "…"`, `radar issue unlink <ticket>`.

## What happens to the issue

Its PR names the issue in its title (`ENG-123: …`) and closes it in its body (`Closes ENG-123`), or only names an issue that has children (`Part of ENG-100`). A PR in a repo that requires issues doesn't open without one. Radar moves the issue to In Review when the PR opens and to Done when it merges, and closes a parent issue once every child is done, never before: a customer-facing issue stays open until all its work is. Radar's ids never go into an issue, as into a PR.
