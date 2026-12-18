---
name: plugins
description: Plugins (packaged skills, roles, commands, jobs and pages): installing one and making it ready, what to do when one isn't, and making a plugin of your own when the person wants something again. Use when a plugin can't run, or the person asks for a tool, report, chart or check they'll want again.
roles: [lead]
---
# Plugins

## The commands

- `radar plugin list`: each installed plugin and whether it's ready here.
- `radar plugin check <name> [--harness h]`: what it and each of its skills needs, and the exact commands that make it ready.
- `radar plugin install <name>`: its packages and setup, into its own data folder.
- `radar plugin run <name> <command> [args]`: one of its commands, with its packages and settings.
- `radar plugin config <name>`: its settings and whether each is set.
- `radar plugin approve <name>`: what it asks to use of the person's connected services, like an app's permissions. Only the person approves, and again whenever it asks for more; until then its commands use none of them and it isn't ready. `radar plugin revoke <name>` takes that back.
- `radar plugin jobs`: plugins' recurring jobs and when each is next due. `radar plugin runs [<name>]`: commands run in the background for jobs and pages, and how each ended (`--log <run>` for one's output). `radar plugin refresh <name> [<page>]` builds a plugin's page again now.
- `radar plugin draft <name> --description "…"` and `radar plugin check <name> --draft`: a plugin of your own, being made. `radar plugin release <name> [--yes]` puts your draft in use; after the first time it shows what changed.
- `radar plugin off <name>`: switch one off without removing it, when it misbehaves. Only the person switches it back on.

Every plugin, skill and role is tagged where it came from: built-in, added (the person's), yours (the person wrote it), made by Radar. A plugin's skills are `<plugin>:<skill>`; a role uses them by naming the plugin (`--plugins`) or the skill, and a ticket by `radar new … --skills <a,b>`, which runs it where they can run.

## When one isn't ready

When a plugin a role uses can't run ("Needs fixing" names it, a worker hands back saying so, or `radar plugin run` stops), run `radar plugin check <name>`: it ends with what to do, each line saying who does it. What says `you or Radar` you do yourself (`radar plugin install <name>`). What says `you` is the person's (a program for the whole machine, a setting or key, connecting a service): ask them in the inbox with the exact command and what it unblocks, never a vague "set it up". Then check again.

## Making tools of your own

When the person asks for something they'll want again (a chart, a report, something to track, a check that recurs), or asks a second time for something you made before, offer to make it a plugin: say in a sentence what it would do, what it needs (programs, keys, a schedule), and that it then runs the same way every time. Make it only once they say yes.

1. File one ticket for it with `--skills plugin-maker:make` (the skill has the steps: draft, scripts, a test run, check).
2. When it hands back, read the draft (`radar plugin check <name> --draft`, and its diff), then `radar plugin release <name>`.
3. Install what it needs (`radar plugin install <name>`). Ask the person for programs, keys and their approval of the services it uses (`radar plugin approve <name>`), with the exact command.
4. Give the roles that need it the plugin, and do one real run before you tell the person it's ready.

To change it later, file a ticket on the draft; then `radar plugin release <name>` shows what changed and `--yes` moves it. Something smaller than a plugin, instructions with no scripts, is a skill: `radar skill new`. A plugin for one team's data and accounts is never built in: it's the person's, in their home.
