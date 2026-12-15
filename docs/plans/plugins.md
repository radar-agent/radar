# Plan: plugins and skills, with their requirements

Status: being built in the `plugins` module (`src/plugins/`). Built: 1 (reading and checking, roles that use plugins), 2 (installing, settings, running, MCP servers and `bin/`), 3 (sources: folders, git, Claude Code and Codex marketplaces; pinning, update, remove), 4 (ready where it runs: skill labels, prompt notes, route preference, placement, the briefing, recurring jobs).

A skill is instructions an agent follows, and often the scripts, references and assets it uses. Radar's skills today are instructions only (`defaults/skills/`, yours in `~/.radar/skills/`, chosen by name per role and put in the prompt by `src/context/compile.ts`). The skills people actually use do more: a demo-video skill records the product with Playwright, narrates with edge-tts and cuts with ffmpeg; a daily error sweep or an account-health report reads Datadog, Sentry, a CRM and Linear. Each says what it needs in prose or a shell script, and nothing checks it before an agent is halfway through.

This plan lets Radar install, check and run them on any harness, using the formats Anthropic and others already publish, and adding only what they don't cover.

## The formats this builds on

- **Agent Skills** (agentskills.io, an open standard Anthropic created; Claude Code and Codex read it). A skill is a folder: `SKILL.md` (frontmatter `name`, `description`, optional `license`, `compatibility`, `metadata`, `allowed-tools`) and optional `scripts/`, `references/`, `assets/`. Requirements are only free text in `compatibility` (500 characters at most). Validator: `skills-ref validate`.
- **Claude Code plugins** (code.claude.com/docs/en/plugins-reference): the package that carries skills. `.claude-plugin/plugin.json` (only `name` required) and a fixed layout: `skills/<name>/SKILL.md`, `.mcp.json`, `bin/` (put on the agent's `PATH`), `hooks/`, `agents/`, `commands/`. What it already declares:
  - `userConfig`: settings the plugin needs, typed (`string`, `number`, `boolean`, `directory`, `file`), with `title`, `description`, `required`, `default`, and `sensitive: true` for a secret (kept in secure storage). Used as `${user_config.KEY}`, and as `CLAUDE_PLUGIN_OPTION_<KEY>` in hooks.
  - `${CLAUDE_PLUGIN_ROOT}` (the installed copy; changes on update) and `${CLAUDE_PLUGIN_DATA}` (`~/.claude/plugins/data/<id>/`, kept across updates, "for installed dependencies such as `node_modules`, generated code, and caches").
  - Node packages: a `package.json` with a lockfile at the plugin root is installed for you (exact versions, no install scripts). Python, and anything else, is left to the plugin.
  - `dependencies` (other plugins), `engines` (`{ "claude-code": ">=2.1.400" }`), `network.hosts` (informational), `version` (pins the plugin until it changes; leave it out to follow commits).
  - `metadata`: "free-form, not read by Claude Code". Unknown top-level keys are stripped with a warning, so this is where another tool's fields go.
  - `claude plugin validate <path> [--strict]` checks a manifest.
- **Claude Code marketplaces**: `.claude-plugin/marketplace.json` (`name`, `owner`, `plugins`), each entry a `name` and a `source`: a relative path, `github` (`repo`, `ref`, `sha`), a git `url`, `git-subdir`, `npm`, an `archive` with its `sha256`. Teams already share their plugins this way.
- **MCP Bundles** (Anthropic's `.mcpb`, `manifest.json`, spec 0.3): the one Anthropic format with structured requirements: `compatibility: { platforms: ["darwin", "linux", "win32"], runtimes: { python: ">=3.8,<4.0", node: ">=16.0.0" }, <client>: "<range>" }`, the same `user_config` as plugins, and a `uv` server type that declares Python packages in a `pyproject.toml` for the host to install.
- **Codex plugins** use the same shape: `.codex-plugin/plugin.json` (`name`, `version`, `description`, `author`, `skills`, plus Codex's `apps` and `interface`), `.mcp.json`, and a marketplace at `.agents/plugins/marketplace.json`.

Every harness also keeps its own copy of skills: on this machine the same ones sit in `~/.claude/skills`, `~/.pi/agent/skills` and `~/.agents/skills`, and Codex and Grok Build keep theirs. Switching harness switches skills: the same problem as MCP sign-ins (`docs/plans/services.md` section 9).

## The decision: a Radar plugin is a Claude Code plugin

- **No new format.** A Radar plugin is a Claude Code plugin: the same folder, the same `.claude-plugin/plugin.json`, the same `skills/`, `.mcp.json`, `bin/` and `package.json`. Radar also reads `.codex-plugin/plugin.json`. A plugin written for Radar still installs and works in Claude Code, and an existing marketplace installs into Radar unchanged.
- **Radar uses what's there, with its meaning:** `userConfig` (a `sensitive` value goes in Radar's vault), `${CLAUDE_PLUGIN_ROOT}` and `${CLAUDE_PLUGIN_DATA}` (Radar sets both, the data folder under `~/.radar/`), `package.json` and its lockfile, `dependencies`, `engines` (`"radar": ">=0.3.0"` beside `"claude-code"`), `network.hosts`, `version`.
- **What none of them covers goes in `metadata.radar`**, named after MCP Bundles' fields where one exists, so a developer who knows one knows the other:

| `metadata.radar` | What it says | Where the name comes from |
|---|---|---|
| `compatibility.platforms`, `compatibility.runtimes` | `["darwin", "linux"]`; `{ "python": ">=3.9", "node": ">=18" }` | MCP Bundles, exactly |
| `programs` | Programs on `PATH`: name, version range, how to read the version, an extra check, how to install per package manager | new |
| `setup` | Steps run once into the data folder, each with a file that says it's done (Playwright's browser, downloaded fonts) | new |
| `env` | Variables its scripts read, set from Radar's paths (`"DEMO_VIDEO_CACHE": "${CLAUDE_PLUGIN_DATA}"`) | the `${…}` substitutions of both formats |
| `harness` | Abilities the run needs: `artifacts`, `mcp`, `subagents`, `web`, `images` | new; checked against each adapter's `supports` |
| `services` | Radar services and the access needed: `{ "linear": "write" }` | new |
| `attended` | Needs the person there; unattended runs skip it | new |
| `outputs` | What it makes, best first: `["artifact", "google-doc", "file"]` | new |
| `skills.<name>` | Any of the above for one skill only, when a plugin has several and only one needs ffmpeg | new |

- **Python follows MCP Bundles' `uv` type:** a `pyproject.toml` (and `uv.lock`) at the plugin root, installed by `uv sync` into `${CLAUDE_PLUGIN_DATA}/.venv`. **Node follows Claude Code:** `package.json` and its lockfile, installed into the data folder.
- **A bare skill** (a folder with only `SKILL.md`) still works: Radar treats it as a plugin of one, and shows its `compatibility` text without checking it. To have requirements checked, make it a plugin.
- We extend inside `metadata` rather than fork. Once `metadata.radar` has carried real plugins, `programs` and `harness` are worth proposing to the Agent Skills and plugin formats.

### Example: a demo-video plugin, packaged

A plugin of the kind teams already write: a skill that records a product walkthrough and builds a narrated, branded video, whose requirements live in its `SKILL.md` prose and a Mac-only `scripts/check_prereqs.sh`. The check script becomes data. Its folder gains a `pyproject.toml` (`edge-tts`, with `kokoro-onnx` as an optional extra) and a `package.json` with its lockfile (`playwright`), which Claude Code also installs on its own.

```json
{
  "name": "demo-video",
  "description": "Build a branded product demo video from a screen recording, with narration and captions",
  "engines": { "radar": ">=0.3.0" },
  "network": { "hosts": ["brand.example.com", "speech.platform.bing.com", "api.openai.com"] },
  "userConfig": {
    "openai_api_key": {
      "type": "string", "title": "OpenAI API key", "sensitive": true, "required": false,
      "description": "Only for paid narration (gpt-4o-mini-tts), with the requester's approval"
    }
  },
  "metadata": {
    "radar": {
      "compatibility": { "platforms": ["darwin", "linux"], "runtimes": { "python": ">=3.9", "node": ">=18" } },
      "programs": [
        {
          "name": "ffmpeg", "version": ">=7", "versionFrom": ["ffmpeg", "-version"],
          "check": ["sh", "-c", "ffmpeg -hide_banner -encoders | grep -q libx264"], "checkSays": "ffmpeg needs libx264",
          "install": { "brew": "ffmpeg", "apt": "ffmpeg" }
        }
      ],
      "setup": [
        { "run": ["npx", "playwright", "install", "chromium"], "done": "ms-playwright", "env": { "PLAYWRIGHT_BROWSERS_PATH": "${CLAUDE_PLUGIN_DATA}/ms-playwright" } },
        { "run": ["python3", "${CLAUDE_PLUGIN_ROOT}/skills/demo-video/scripts/fetch_brand.py"], "done": "brand/fonts.json" }
      ],
      "env": { "DEMO_VIDEO_CACHE": "${CLAUDE_PLUGIN_DATA}", "OPENAI_API_KEY": "${user_config.openai_api_key}" },
      "attended": true,
      "outputs": ["file"]
    }
  }
}
```

A plugin that turns call transcripts into Linear issues needs only `"metadata": { "radar": { "services": { "linear": "write" } } }`. A plugin that makes a Claude artifact says `"harness": ["artifacts"]` and `"outputs": ["artifact", "google-doc", "file"]`.

## What Radar does with it

- **Checks it.** `radar plugin check <name> [--machine m] [--harness h]` validates the manifest the way `claude plugin validate` does, and each `SKILL.md` against Agent Skills (a `SKILL.md` without the required `name` is common in the wild; Radar takes the folder's name and says so). Then it checks each requirement and prints the plugin, and each of its skills, as **ready**, **installable** (what's missing Radar can install, each step listed) or **unavailable** (what's missing and how to get it: connect Linear, a harness with artifacts and usage left). `radar plugin list` shows them all.
- **Installs what's missing, into the data folder.** `uv` for Python, the lockfile for Node, `setup` steps in order. A system program is installed only with your OK: Radar shows the exact command (`brew install ffmpeg`) and runs it once you approve. Everything a plugin installs or keeps is under `~/.radar/plugins/` (the copy) and `~/.radar/plugins-data/<id>/` (its data), counted in `radar doctor`'s disk check; removing a plugin moves both to the trash.
- **Runs its scripts with what they need.** `radar plugin run <name> <command> [args]` runs a script with the plugin's Python and Node, its `env`, `${CLAUDE_PLUGIN_ROOT}` and `${CLAUDE_PLUGIN_DATA}`, and its `sensitive` settings from the vault, in that process only (as `radar mcp-run` does for a local MCP server). `bin/` is on the agent's `PATH`, as in Claude Code. Every command still goes through the policy engine.
- **Shows each agent what's ready where it runs.** The briefing and the prompt list a role's ready skills; one that's installable or unavailable is listed with what would make it ready, so the lead can ask the person or route the work elsewhere.
- **Places work by it.** A ticket can name the skills it needs (`--skills demo-video`); the conductor places it on a machine where they're ready and picks a configuration with the `harness` abilities they ask for. An artifact skill goes to Claude Code while it has usage left, and waits, or falls back to its next `outputs`, when none is free.
- **Gives every harness one copy.** Plugins live once, in Radar, and each harness gets their skills from Radar: in the prompt today, and through the harness's own skill loading where its adapter `supports.skills`, so a skill is read in full only when it applies.
- **Takes the rest of a plugin through Radar.** Its `.mcp.json` servers become Radar's MCP servers: Radar holds their sign-ins and gives them to every harness it runs, so a plugin's server is set up once and works on Claude Code, Codex and pi alike (`docs/plans/services.md` section 9), its `userConfig` goes to the vault and config, its `commands/` are read as skills. **Its hooks are never installed**: every agent's tool call goes through Radar's hook, and a plugin's would sit beside it.

## On each harness

Almost everything above is Radar's, so it works the same on every harness: the check, installs, the data folder, `env`, secrets, `radar plugin run`, `bin/` on the `PATH` Radar gives the run, and placement. Claude Code doesn't put `${CLAUDE_PLUGIN_ROOT}` or `${CLAUDE_PLUGIN_DATA}` in its Bash tool's environment either, so `radar plugin run` setting them is what makes a plugin's scripts work anywhere. What differs is how a harness takes skills and MCP servers:

| Harness | Skills | A plugin's MCP servers |
|---|---|---|
| Claude Code | in the prompt today; natively later through the run's `--settings` (never the person's own config) | `--mcp-config`, through Radar |
| Codex | in the prompt today; natively later | `-c mcp_servers…`, through Radar (a credentialed server through `radar mcp-proxy`, services.md section 9) |
| pi (1.8.0) | in the prompt today (the adapter passes `--no-skills`); natively with `--skill <path>` per skill, which reads the Agent Skills format | through Radar like every server: Radar's pi extension starts `radar mcp-proxy` for each server the role gets and registers its tools as `mcp__<server>__<tool>`, so the hook sees each (services.md section 9). pi's own MCP files are never used |
| Grok Build | in the prompt | none yet: its MCP calls go through one generic tool the hook can't see into, until its adapter can register tools by name as pi's extension does |

A skill that needs a harness ability (`artifacts`) isn't ready on one without it: route choice sends that work to a configuration that has it, rather than starting it where it can't finish.

## Getting plugins in

- `radar plugin add <folder | git URL[#ref] | marketplace> [<plugin>]`, where a marketplace is a Claude Code or Codex one, read as each defines its sources (`radar plugin add github:<org>/<marketplace-repo> demo-video`). A git source is pinned to its commit; `radar plugin update` moves it, showing what changed in the manifest and the scripts.
- **Trust.** A plugin's scripts run as you. `add` shows what it will run and install before it does.

## Packaging existing skills

- **First, one with real requirements,** like the demo-video example above: the test of the format.
- **Then skills with no requirements,** which install as they are, and ones that need a service.
- **Skills split in two.** Instructions with scripts, settings and a schedule (a release-notes or meeting-summary skill, a weekly chart, a usage report) become plugins: `metadata.radar.jobs` covers what recurs. Ones that need tables of their own or a page in the web UI (an account-health dashboard with its own database) become modules (`docs/plans/modules.md`) that bring a skill with them.
- A **packager** skill does the work: read the skill and its scripts, list what they call (programs, imports, environment variables, services, MCP tools), write the manifest, run `radar plugin check` in a scratch home, and show the person what it found.

## Fit with modules

Plugins are an extension point of `docs/plans/modules.md`: Radar's built-in skills become a plugin of their own, read through the same registry as yours. Each kind of requirement (`programs`, `runtimes`, `services`, `harness` …) has one checker, so a new kind is a checker added, not a change to the rest. A code module from a package (step 10 there) will use the same manifest, with its code named in `metadata.radar`.

## Order of work

1. **Reading and checking:** the manifest's TypeBox schema (Claude Code's fields and `metadata.radar`), Agent Skills validation, `radar plugin check` and `list`; no installs. A demo-video plugin like the example as the fixture, against fakes.
2. **Installing and running:** the data folder, `uv` and the lockfile, `setup` steps, programs with the person's OK, `userConfig` into the vault, `radar plugin run`.
3. **Sources:** a folder, a git URL, a Claude Code or Codex marketplace; pinning and `update`.
4. **Ready where it runs:** the briefing and the prompt, tickets that name skills, placement and route choice.
5. **Built-in plugins and origins:** plugins that ship with Radar (`defaults/plugins/`), and every plugin, skill and role tagged with where it came from (built-in, added, yours, made by Radar). Radar's own skills stay plain skills, so nothing that names one changes. Native skill delivery per harness waits (see "Still to check").
6. **Radar makes its own plugins:** a built-in plugin with the skills to make, test and package one; Radar drafts each in `~/.radar/plugins-drafts/<name>/` (a git repository), checks it in a scratch home, and adds it from there (the lead may add and update from its own drafts, never from elsewhere) once the person has said yes.
7. **Plugins people browse and run on their own:** the Plugins page in the web UI and a plugin's own pages (sandboxed), the listing fields of a store (`displayName`, `tagline`, `icon`, `category`, `useFor`, `examples`, `screenshots`, `links`, `privacy`), an on/off switch, one output style for everything Radar makes (`outputStyle`, `RADAR_STYLE_*`), scripts that use Radar's sign-ins (`radar mcp call`, `--json` on service reads), and jobs that run a command with no agent.

### What building it taught

- **Step 1 (built).** The plugins module adds one core point, `LAYER_SOURCES`: each installed plugin's `skills/` and `agents/` folders become a layer under the person's and over the modules', with the plugin's name as a prefix (`demo-video:narrator`). The person's home layer may hold the same prefixed name, which is how a person overrides a plugin's role or skill, and a role copied from a plugin is written in Radar's format. A layered skill is named by its folder, never its frontmatter, so a plugin's skill can't take a built-in's name.
- **Harness abilities** are a `supports.abilities` map on each adapter (`artifacts`, `mcp`, `subagents`, `web`, `images`), each `true` or `"interactive"`. Claude Code's artifacts are `"interactive"`: a headless `-p` run has no Artifact tools, so a skill that needs them is ready for the lead and for interactive workers only. Radar gives no agent the Task tool, so `subagents` is no harness's today.
- **A role's "tools" were already taken:** `tools:` names harness tools. A role names plugins with `plugins:` (every skill, server and command of each) and single plugin skills in `skills:`; adding a plugin widens a role, as adding an MCP server does.
- **Python needs uv.** `uv sync` with `UV_PROJECT_ENVIRONMENT` in the data folder is the only install path; without uv the plugin is installable once uv is (with the person's OK).
- **Step 2 (built).** One source of advice (`advice.ts`): every report of a plugin that isn't ready ends in the same actions, each a command and who runs it (the person, or the person or Radar). `radar plugin run` checks first and stops with them. Node's install copies `package.json` and its lockfile into the data folder and runs there, as Claude Code's docs advise; each install leaves a stamp of what it installed from. A program that's too old is upgraded (`brew upgrade`), not installed. `bin/` reaches agents through shims in `~/.radar/plugins-bin/`, last on `PATH` (a new core point, `AGENT_PATH`), each running `radar plugin run`, so a worker whose role doesn't use the plugin is refused. A local MCP server starts through `radar plugin mcp-serve`, which fills `${user_config.*}` in that process only; a hosted one that needs headers from a setting isn't given yet. Doctor got a point (`DOCTOR_CHECKS`).
- **Step 3 (built).** `add` copies and runs nothing, so "shows what it will run before it does" is what `add` prints; `update` is two-step (shown, then `--yes`). A clone is staged under `~/.radar/plugins/.staging/` and what's left of it goes to the trash, so no clone lives outside Radar's folders. A marketplace entry is a relative path (in the same commit), `github`, `url`, `git-subdir` or Codex's `local`; `npm` entries aren't fetched. The entry's name must be the plugin's. A plugin's source records its marketplace (`via`), so `update` reads the marketplace again.
- **Step 4 (built).** A ticket's `skill:` labels join its run's skills in core (`ticketSkills` in compile.ts), so a skill a ticket names also ships to a worker machine. Route preference is a route advisor, not a new point: advisors answer in order and the first decides, so an experiment the evals module runs on a ticket wins over the plugins module's preference. Placement got a point (`PLACEMENT_RULES`); work that uses a plugin with anything installed stays on the hub until worker machines build plugin environments. A job waits on its own skill's readiness, not its plugin's other skills; its schedule counts from when Radar first read it.
- **Step 5 (built).** Built-in plugins are a second folder the plugins module reads, under the person's: a plugin of yours with a built-in's name replaces it, and a built-in one is neither updated nor removed by hand. Origin is a property of a layer (`Origin` in layers.ts): a found layer says its own, and the home layer's is `yours` until the event log shows the lead created the file (`made by Radar`). Which of your plugins Radar made is kept in `~/.radar/plugins/.origins.json`, never read from the plugin's files, which can say anything. Native skill delivery moved to "Still to check": every harness already gets skills in the prompt and loads the rest with `radar skill <name>`, so native loading is an optimisation that needs paid runs to verify on each harness.
- **Step 6 (built).** A draft is a git repository, and releasing it is `add` from a git source: a clone of its last commit, so an install's leftovers and uncommitted work never go in, and every release has a commit. The lead releases (`radar plugin release`) only its own drafts; `add`, `update` and `remove` stay the person's, refused to every agent. Workers write in `plugins-drafts/` through a new policy point (`HOME_WRITABLE`). The packager became the built-in `plugin-maker` plugin (`make` and `package`), so it goes when the plugins module does. That a plugin should exist is the lead's judgment, guided by its operating notes, and the person's yes comes first; nothing in code detects a repeated request.
- **Step 7 (built).** A plugin's page is a file served under a link the server signs (an HMAC of the server's token), checked before the session cookie, with a CSP `sandbox` and no `allow-same-origin`: its scripts run in an opaque origin and can't use Radar's session, so a page is something the plugin wrote, never a window into Radar. The UI's routes became a core point (`UI_ROUTES`) a module fills, with raw responses for files. A plugin's off switch is a file (`plugins/.off.json`) the layer cache watches; switching on is the person's, switching off also the lead's (a misbehaving plugin). The output style is core: a style is `styles/<name>.tokens.json` plus an optional folder with `guide.md` and `kit/`, every agent's prompt says where they are, and a plugin's commands get them as `RADAR_STYLE_*`. Scripts reach services through Radar rather than with tokens of their own: `radar mcp call` signs in as an agent's server would, and a plugin's command (marked by `RADAR_PLUGIN` and `RADAR_PLUGIN_SERVICES`, which the services module reads by name, never by import) may use only what its manifest's `services` names, read-only unless it says `write`. That holds a plugin to its word; it isn't a sandbox. A job with `run` starts `radar plugin run-job` detached, so it outlives the conductor's tick; each run is a `plugin_runs` row closed by the process that ran it, or as lost when that process is gone. Left out: event hooks (a plugin's command on a Radar event), a plugin's own reads of Radar's records beyond the CLI, and git-host API access through Radar.
- **Scopes (built).** The services a plugin names are its scopes: the person approves them (`plugin_grants`, `radar plugin approve`, at install, or the Access panel), and a plugin's command then uses them whichever role runs it; a plugin asking for more gets none until approved again. The grant reaches the services module through `RADAR_PLUGIN_SERVICES`, so neither module imports the other; the policy refuses an agent setting it. Not yet: an inbox ask when an update asks for more, services a plugin marks optional, and network hosts as scopes.
- **Commands (`commands/*.md`) aren't read yet,** and a plugin's hooks are never installed: every agent tool call already goes through Radar's hook.
- **Recurring jobs** belong in `metadata.radar.jobs` (a skill, a schedule, a brief): reports that run weekly or every weekday are the first plugins people write.

## Still to check

- Native skill delivery: Claude Code through the run's `--settings`, pi through `--skill <path>`, Codex's own. Each needs a real run to verify, and saves prompt tokens rather than adding anything an agent can't do today.
- Whether `uv` is fine as a requirement of Radar, or Python should fall back to `python -m venv`.
- How a plugin's scripts and environment reach a worker machine (today `src/node/skills.ts` ships text up to 1 MiB): build the environment there from the manifest, never copy it.
- Whether pi's `--skill <path>` still loads a skill when `--no-skills` is passed (which turns off pi's own discovery of the person's skills), or the adapter needs another way to keep those out.
- Whether a pi extension can register tools after an async start (it asks `radar mcp-proxy` for them), or must have them before the session begins.
- Whether Claude Code warns on an `engines` key it doesn't know (`radar`). If it does, the Radar version moves into `metadata.radar.engines`.
