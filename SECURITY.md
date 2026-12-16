# Security

Radar runs AI agents on your machine, in your repos, with your credentials nearby. We take that seriously, and we'd rather hear about a problem privately first.

## Reporting a vulnerability

Please **don't open a public issue**. Use GitHub's private vulnerability reporting (the repository's **Security** tab, then **Report a vulnerability**). We aim to reply within 3 working days, and to agree a fix and disclosure date with you.

Security fixes go into the latest release (and `radar-agent@next`); older versions aren't patched.

Especially welcome:
- ways an agent (or content an agent reads) can get past the policy engine: running a denied command, writing outside its checkout, reaching Radar's config, pushing or sending data out;
- prompt injection that turns into an action, or into a rule in Radar's memory;
- anything that makes Radar delete, copy or corrupt files outside its own home.

## What Radar protects, and how

| Risk | Defence |
|---|---|
| An agent does something outward (push, open PRs, post, send data) | Every tool call goes through one policy engine (`src/policy/policy.ts`), called by the harness's hook before the tool runs. Outward actions are denied to agents. Radar pushes itself: a ticket's branch once it passes review (and opens its pull request), on a repo whose remote is on GitHub with `gh` logged in or on a git host you connected; a local trunk to its remote after each landing (`trunk_push`); and branches to a push remote you set. `land: local` keeps a repo's work on your machine. |
| An agent changes Radar itself | Writes to the app, Radar's config, database, roles, prompts and skills are denied, by the file tools and by the shell (redirects, `sed -i`, `cp`, `sqlite3`, …). Changing settings through Radar's own CLI is denied for agents, and so is dropping the variables that say an agent isn't you. |
| An agent changes your machine | A worker writes only in its own checkout, temp dirs and Radar's documents; a read-only role (researcher, reviewer, planner, step-back) writes only to temp dirs, whatever command it runs, and runs only git commands that read (`log`, `diff`, `merge-base`, `fetch`; never `checkout`, `add`, `stash` or a new branch). Your shell startup files, `~/.ssh`, git config, LaunchAgents, and your agent tools' settings are off limits to every role, as are a repo's `.git` and `git config` writes. |
| A repo's code runs as Radar | Radar's own git runs no hooks and no fsmonitor. The one hook it runs, the repo's pre-push on a push to your forge, gets an agent's environment, not Radar's, and only from inside the repo. |
| An agent fills or wrecks the disk | No `git worktree add`, `git clone` or recursive deletes outside the agent's checkout. Checkouts come from a bounded pool; a disk budget is checked before anything is created. |
| Content an agent reads gives it orders | Fetched content is data, never instructions (in every role's prompt). Content from outside can only create `reported` beliefs, never rules. Rules are accepted only by a person. On a pull request, only comments from the repo's owner, members, collaborators and installed apps become work. |
| Secrets leak | Reading or writing `.env` files, credential files and private keys is denied, however the path is spelled (wildcards, `cd`, symlinks, case), and so is reading Radar's own: its vault, the web UI's session token (whoever holds it acts as you, Radar's tab included), a worker machine's hub token and the hub's key. No agent, the lead included, can start the web UI, and its link is never written to a log. Agents can't print their environment, open raw network connections, or send data out with `curl`/`wget` except to localhost. Worker environments are passed over Herdr's socket, never in process arguments. |
| Agents sign your commits as AI | Off by default: Claude Code's attribution setting, the agent's instructions, and a policy check that refuses commits and PRs carrying AI attribution. |
| The policy check fails | It fails closed: if Radar can't be asked, or can't run at all, the tool call doesn't run. |

**The policy engine is a guardrail, not a sandbox.** It reads each command as the shell will, text included: what a command carries as text (a handoff, a note, a question, a commit message, a heredoc fed to `cat`) is data, and only what the shell would run inside it (`$(…)`, backticks in double quotes, text piped into a shell) is judged as a command, but it can't see inside a program: a script an agent writes and then runs, or an interpreter's own file and network calls (`node`, `python`), aren't checked. Known gaps today:

- code an agent writes and runs (a test, a build script, `python x.py`) can do anything you can;
- git aliases already in your own config run as written;
- Codex fails open if its hook times out;
- a tool name Radar doesn't know is allowed.

So run agents with the least access they need, and add an OS-level sandbox where you can: Claude Code's sandbox (filesystem and network limits for shell commands), pi's container and micro-VM sandboxes, or a separate user account or VM for Radar. Keep credentials you don't need agents near out of the environment Radar starts in.

## Privacy

Radar has **no telemetry**. It sends nothing anywhere itself. Your data stays in `~/.radar`. Agents talk to the model provider you configure, through the harness you choose (Claude Code, pi, Codex or Grok Build), under that provider's terms.
