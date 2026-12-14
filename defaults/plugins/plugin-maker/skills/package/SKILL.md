---
name: package
description: Packaging an existing skill (a folder with a SKILL.md and maybe scripts) as a plugin Radar can check, install and run, by finding everything it calls and declaring it. Use on a ticket that asks to turn a skill into a plugin.
---

# Packaging a skill as a plugin

A skill written for one person's machine usually works because that machine happens to have the right programs, packages and keys. Packaging finds each of those and writes them down, so Radar can check them anywhere and say what's missing.

1. **Start a draft** with the skill's name: `radar plugin draft <name> --description "…"`. Copy the skill's folder into `skills/<name>/` of the draft, in place of the one the draft started with.
2. **Read everything it runs**, its SKILL.md and every script, and list what it calls:
   - **Programs:** anything run by name (`ffmpeg`, `gh`, `jq`, `curl`). Each goes in `metadata.radar.programs`, with the command that checks it and how to install it (`brew`, `apt`).
   - **Python and Node packages:** each import that isn't the standard library. They go in `pyproject.toml` (then `uv lock`) or `package.json` with its lockfile.
   - **Environment variables and keys:** each one becomes a `userConfig` setting (`sensitive: true` for a key), passed in through `metadata.radar.env`.
   - **Paths of the machine it was written on:** each becomes a setting, or `${CLAUDE_PLUGIN_DATA}` for what it keeps.
   - **Services and MCP tools:** a connected service goes in `services`. An MCP server it starts goes in `.mcp.json`.
   - **What it needs of the agent:** artifacts, the web, images, or the person there (`harness`, `attended`).
   - **A schedule** it's run on: `jobs`.
3. **Fix what only worked by luck:** a hardcoded path, a name, a key in a file. Change it to a setting, and say what you changed.
4. **Check it:** `radar plugin check <name> --draft` must show no problems that stop it. Test what you can without the person's keys (see the plugin-maker:make skill, "Test it in the draft").
5. **Commit and hand back:** list everything you found it needs, what you changed, and what the person must provide. Your lead releases it with `radar plugin release <name>`.
