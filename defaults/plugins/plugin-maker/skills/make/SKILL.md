---
name: make
description: Making a plugin of Radar's own, or changing one Radar made. Drafting it, writing its skill and scripts, declaring what it needs, testing it, and handing it back to be released. Use on a ticket that asks for a new plugin, or a change to one Radar made.
---

# Making a plugin

A plugin turns a job the person will want again (a chart, a report, a check, something to track) into a tool that runs the same way every time, on any AI coding tool Radar runs. You write it in a **draft**. It runs nothing until your lead releases it.

## 1. Start or open the draft

- A new plugin: `radar plugin draft <name> --description "<what it does, and when to use it>"`. The draft is `~/.radar/plugins-drafts/<name>/`, a git repository with one skill to fill in.
- A change to one Radar made: work in its draft, which is already there.

## 2. Write it

A plugin is Claude Code's plugin layout:

```
<name>/
  .claude-plugin/plugin.json   what it is and what it needs
  skills/<skill>/SKILL.md      when to use it, then the steps
  skills/<skill>/scripts/      the scripts the steps run
  bin/                         commands an agent runs by name (optional)
  pyproject.toml, uv.lock      its Python packages (optional)
  package.json, lockfile       its Node packages (optional)
```

- **The skill.** Its frontmatter is `name` (the folder's name) and `description`: what it does and when to use it, which is how an agent decides to load it. The body is steps for an agent that has never done the job: where the data comes from, what to run, what the result looks like, and where it goes.
- **Scripts for what's mechanical, words for judgment.** Fetching data, computing numbers or drawing a chart is a script. The skill says when to run it and what to check in what it made. Run a script as `radar plugin run <plugin> <path or command> [args]` once released: that gives it the plugin's packages and settings.
- **Nothing fixed in a file:** no paths of this machine, no names of people, no keys. A setting goes in `userConfig`, and a script reads it from `CLAUDE_PLUGIN_OPTION_<KEY>`. Anything a script keeps between runs goes in `${CLAUDE_PLUGIN_DATA}`.
- **Packages:** Python with a `pyproject.toml` and its `uv.lock` (`uv lock`). Node with a `package.json` and its lockfile.
- **What it needs goes in `metadata.radar`**, so Radar can check it before work starts and say what's missing:

```json
{
  "name": "uptime-chart",
  "version": "0.1.0",
  "description": "A weekly chart of a site's uptime and response times, as a page to share.",
  "userConfig": {
    "site": { "description": "The site to chart, as its URL" },
    "token": { "description": "A read-only token for the monitoring service", "sensitive": true }
  },
  "metadata": {
    "radar": {
      "programs": [{ "name": "jq", "check": "jq --version", "install": { "brew": "jq" } }],
      "runtimes": { "python": ">=3.11" },
      "env": { "SITE": "${user_config.site}" },
      "skills": { "uptime-chart": { "harness": ["artifacts"] } },
      "jobs": [{ "name": "weekly", "skill": "uptime-chart", "every": "friday", "at": "15:00", "brief": "Chart this week's uptime." }]
    }
  }
}
```

The fields are `programs` (each with how to check and install it), `runtimes`, `setup` (steps run once), `env`, `services` (a connected service such as Linear), `harness` (abilities: `artifacts`, `web`, `images`, `mcp`), `attended` (only with the person there), `outputs`, `skills.<name>` (any of these for one skill), and `jobs` (work on a schedule: `every` and `at`, or `cron`). Declare only what it really needs.

## 3. Test it in the draft

- Run its scripts on sample data in the draft or a temp folder. Use no real keys, and write nothing anywhere else.
- Install its packages only inside the draft (`uv sync`, `npm ci --ignore-scripts`). They're ignored by git and never released. Don't install programs for the whole machine: name them in `programs` and say so in your handoff.
- `radar plugin check <name> --draft` must show no problems that stop it. It also lists what the person will need to do.

## 4. Commit and hand back

- Commit everything in the draft, saying what changed: only what's committed is released.
- Hand back with what the plugin does, how you tested it (and what you couldn't test without the person's keys or programs), what the person must do, and the command that puts it in use: `radar plugin release <name>`. Your lead runs it, never you.
