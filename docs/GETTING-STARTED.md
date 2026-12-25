# Getting started

This guide takes about ten minutes. You install Radar, watch an agent fix a bug, then point Radar at your own code.

- [1. Install what Radar needs](#1-install-what-radar-needs)
- [2. Install Radar](#2-install-radar)
- [3. Your first run: the demo](#3-your-first-run-the-demo)
- [4. Your own repo](#4-your-own-repo)
- [5. Teach it how you work](#5-teach-it-how-you-work)
- [6. Choose your models](#6-choose-your-models)
- [7. Steer the work](#7-steer-the-work)
- [8. Add a worker machine](#8-add-a-worker-machine)
- [Change Radar's character](#change-radars-character)
- [Write in your voice](#write-in-your-voice)
- [Documents and decks in your style](#documents-and-decks-in-your-style)
- [Troubleshooting](#troubleshooting)

## 1. Install what Radar needs

| You need | Why | How |
|---|---|---|
| **Node.js 26** (the current LTS) | Radar is TypeScript that Node runs directly, with its built-in SQLite and Temporal | [nodejs.org](https://nodejs.org) or `nvm install 26` |
| **git** | Each agent works on its own branch | usually already there: `git --version` |
| **Herdr** | The terminal workspace: one tab per agent, plus the conductor and logs | [herdr.dev](https://herdr.dev) |
| **An agent harness** (one is enough) | What actually runs the model | see below |

**Which harness?** A harness is the AI coding tool an agent runs in. One is enough:
- **Claude Code** uses your Claude subscription (or an Anthropic API key). Install it from [claude.com/claude-code](https://claude.com/claude-code) and sign in once by running `claude`.
- **pi** runs models from any provider, such as Anthropic, OpenAI, Google or a model on your own computer. Install it with `npm i -g @earendil-works/pi-coding-agent`, then run `pi auth login`.
- **Codex** uses your ChatGPT plan, or an OpenAI or OpenRouter key. Install it with `npm i -g @openai/codex`, then run `codex login`.
- **Grok Build** uses your Cursor plan, which covers Grok, Claude, GPT and Gemini models, or a Grok subscription. Install it with `curl -fsSL https://x.ai/cli/install.sh | bash`, then run `grok login --device-auth` and choose to sign in with Cursor.

If you have more than one, Radar prefers pi, then Claude Code, then Codex, then Grok Build. To choose one yourself, run `radar init --harness claude`, or `pi`, `codex` or `grok`.

## 2. Install Radar

```sh
npm install -g radar-agent
radar init
```

The npm package is called [`radar-agent`](https://www.npmjs.com/package/radar-agent), because `radar` was taken. The command is `radar`.

To run Radar from source instead, for example to work on Radar itself, clone it and link it. If you've never installed anything globally with pnpm, run `pnpm setup` once and open a new terminal first. That puts pnpm's global folder on your PATH.

```sh
git clone https://github.com/radar-agent/radar && cd radar
pnpm install          # TypeScript for development, and TypeBox: Radar's one runtime dependency (its database contracts)
pnpm add -g link:$PWD # a global `radar` that runs this checkout: your edits take effect immediately
radar init
```

Once a `dist/` folder exists, `radar` runs it instead of `src/`. `pnpm build` makes `dist/`. Delete it to run your edits again.

`radar init` creates `~/.radar`. Your config, memory and work live there, and Radar never writes into its own app folder. Then it checks everything from step 1, and tells you how to fix anything that's missing:

```text
Radar's home is /Users/you/.radar (your config, memory and work live here; nothing goes in the app).
config: /Users/you/.radar/config.json

✓ Node 26.13.1
✓ git version 2.54.0
✓ herdr 0.9.5 (server running)
✓ agents run on Claude Code

Ready. Next:  radar meet   (get to know each other, ~5 min)
              radar demo   (a tiny project with a bug; watch an agent fix it)

Radar works best when it knows you. Talk for about five minutes now? [Y/n/demo]
```

**The get-to-know-you.** Say yes, and you're talking with Radar. It asks what you're working on, what you want help with first, how you like to work, and what you never want done. Radar decides what to ask. You can stop at any point, or say "just get me going" and it sets up the demo.

What you tell it becomes a short profile that every agent starts with (`radar get note me`). Any standing rules you confirm, such as "never add AI attribution to commits", apply from the first task on. Run `radar meet` again whenever you like. It remembers what it knows and only asks about what's new. To skip it, run `radar init --no-meet`.

## 3. Your first run: the demo

```sh
radar demo
radar
```

`radar demo` makes a tiny project in `~/.radar/demo`. It has a bug, where `sum` subtracts instead of adding, and a failing test. Radar files two tickets, its word for tasks: **Fix the failing test**, and **Document the fix**. The second is blocked until the first is done.

`radar` opens Radar's workspace in Herdr. It has these tabs:
- The **radar** tab is where you talk to Radar. Ask it to plan work, file tickets, research something or explain what it knows.
- The **conductor** tab is the part of Radar that starts tickets. It picks up the ready ticket, leases a checkout (a working copy of the code) and opens a new tab for it.
- The **ticket's tab** shows the agent working, one line per step (`▸ Bash npm test`, `▸ Edit sum.js`), then its summary. It ends with `radar done`, which hands the work back for your review.
- The **inbox** tab lists what's waiting on you.
- The **ui** tab opens the web UI.
- The **logs** tab shows everything every Radar process does.

When the agent is done, look at what it did:

```sh
radar show rd-xxxx           # what it did, its handoff note, its branch
git -C ~/.radar/demo log --oneline radar/fix-failing-test   # the branch: a few words of the title
radar status rd-xxxx done    # approve it: the blocked ticket becomes ready, and starts in the same checkout
radar pool                   # one checkout, reused for both tickets
radar usage                  # what it cost
```

### Stopping Radar

Ctrl-C stops only the tab you're in. To stop everything Radar started, run `radar stop` from any terminal, or from the radar tab. It stops things in this order:
1. The conductor stops first, so nothing new starts.
2. Then the workers stop. A ticket that was in progress goes back to todo. Its uncommitted work is saved as a WIP commit on its branch, and its checkout goes back to the pool.
3. Then Radar's own tabs close. Tabs you opened yourself in the workspace stay open.

`radar stop --server` also stops Herdr, which closes every workspace. Run `radar` to bring everything back.

### Secrets

Radar keeps credentials in a vault. These are the API keys and tokens for the services it uses, and for private package registries. On macOS the vault is your keychain. Elsewhere it's `~/.radar/vault.env`, which only you can read. Agents never get these values. Radar reads one only when it acts for an agent, and its guardrails refuse any command that would print one.

```sh
radar secret set LINEAR_API_KEY          # type it at a hidden prompt (never on the command line: shell history)
op read op://Work/Linear/key | radar secret set LINEAR_API_KEY       # or pipe it in
radar secret set LINEAR_API_KEY --ref op://Work/Linear/key           # or point at 1Password, read each time
radar secret import ~/old-project/.env   # move a .env's keys in (prints names only)
radar secret list                        # names, where each lives, the last four characters, when last used
```

Agents also start without your shell's environment. They get paths, locale and toolchains, but not the tokens your `.zshrc` exports. `radar doctor` lists what they don't get. If a tool really needs a variable, pass it by name: `radar patch config config --agentEnvPass MY_TOOL_HOME`. If a stored secret ever shows up in an agent's output, Radar tells you in `radar now` and asks you to replace it.

### Tools from other services (MCP)

Radar, the agent you talk to, can use any service that has an MCP server. Linear is built in (`radar secret set LINEAR_API_KEY`). You can connect anything else yourself, without waiting for a Radar update:

```sh
radar mcp add notion                     # Notion's hosted server (OAuth)
radar mcp login notion                   # sign Radar in once, for every harness it runs on
radar mcp add notion --secret NOTION_MCP_TOKEN    # or, on Business/Enterprise, an MCP token from the vault
radar mcp add wiki --url https://wiki.example.com/mcp --secret WIKI_TOKEN [--header X-Api-Key]
radar mcp add files --command "npx -y some-mcp-server" --secret FILES_KEY   # a local server; FILES_KEY is its env var
radar mcp                                # each one, who it's for, and whether it works
radar services set notion --access read  # only its reading tools (the policy refuses the rest); off to drop it
```

Radar reads a server's secret from the vault each time the agent connects. It never writes the secret into a config or the agent's environment. Each server goes to the lead, Radar itself, unless you name other roles (`--roles lead,coder`). Everything an agent changes through a server is recorded (`radar events`).

Not every harness gets your servers yet:
- Claude Code, Codex and pi get every server.
- Codex and pi reach a hosted server through `radar mcp-proxy`, which adds the secret to each request.
- pi needs `radar mcp login` for a server that signs in with OAuth.
- Grok Build gets none of them yet.

## 4. Your own repo

```sh
radar repo add ~/code/my-app --pool 3 --install "pnpm install --frozen-lockfile --prefer-offline"
```

- `--pool 3` means at most three agents work on this repo at once. Radar creates checkouts as they're needed, up to three, and reuses them from then on.
- `--install` runs in a checkout only when your lockfile changes. Your `node_modules`, build caches and `target/` stay between tickets.
- If the repo is on GitHub and you've logged in the GitHub CLI (`gh auth login`), Radar opens pull requests. Once a ticket passes review, Radar pushes its branch and opens its pull request.
- To keep a repo's work on local branches instead, run `radar repo set my-app --land local`.
- To also push branches when work is handed back, run `radar repo set my-app --push-remote origin --push-on review`.

File work and let it run:

```sh
radar new "Add rate limiting to the API" --repo my-app --priority 1 \
  --brief "Token bucket per API key; 429 with Retry-After" --accept "tests cover the 429 path"
radar new "Document the rate limits" --repo my-app --blocked-by rd-xxxx
radar ready     # what can start now, best first
radar           # the conductor starts what's ready, up to your limits
```

For work that isn't code, give the ticket a role. `--role researcher` answers with sources and changes nothing. You can also use `--role writer` or `--role analyst`.

## 5. Teach it how you work

Radar tells apart two kinds of things you say:
- **A ruling** is a standing rule, like "from now on, always run the linter before committing". Radar asks you to confirm what it covers, then records it. Every agent working in that scope follows it.
- **A suggestion**, like "maybe use zod here?", is weighed on its merits. If Radar would do otherwise, it says so and why.

You can also record a ruling directly:

```sh
radar create journal --type ruling --title "Linting" \
  --rule_statement "Run the linter before every commit" --rule_domain code --rule_scope repo:my-app
```

Radar also learns from your edits. When you change what an agent produced, Radar records the difference. That can be a draft, or code on its branch before you close the ticket. `radar sleep` turns those edits into **candidate** rules. `radar digest` shows you the ones with enough evidence behind them. Nothing becomes a rule until you accept it: `radar patch rule ru-xxxx --status accepted`.

`radar search "<words>"` finds anything Radar knows. `radar get rules --status accepted` shows what every agent is told.

## 6. Choose your models

Every agent runs on a **configuration**, which has four parts:
- The **harness** is the AI coding tool the agent runs in (step 1).
- The **connection** is how the harness reaches models and who pays, such as your Claude subscription, an API key or a server you run.
- The **model** is the AI model itself.
- The **effort** is how hard the model thinks.

Choose them on the **Models** page in the web UI, or with `radar models` in the terminal.

1. **Switch on what Radar can use**, in the "What Radar may use" section. Claude Code and your own servers start switched on. Hosted catalogs, like OpenRouter's hundreds of models, start off. Search for the few you want and switch them on. Turn off any effort level a model shouldn't use, such as `max` on Opus.

   You can give a connection a spending cap per day, week or month. When the cap is reached, Radar either warns you or holds the connection, which means it stops starting agents on it. Your provider's own limits still apply, and Radar holds a connection when the provider reports one.

   Each model is marked by whether its provider can train on what it's sent:
   - **not trained on**
   - **your setting**, for a Claude or ChatGPT plan, where your account's privacy setting decides
   - **may train**
   - **terms unknown**

   Turn on **Never use models that may train on my code**, and only the safe ones run. On OpenRouter, Radar then asks for providers that don't train, on every request (through pi). Once you've turned training off in an account, mark its connection "I've checked". `radar models privacy` shows where each one stands.
2. **Choose who runs what**, in the "Who runs what" section. Give the default, which covers every role, a list of configurations, best first. Put a second and third entry on other connections. Then a usage limit never stops the work: when one connection is held, roles fall through to the next. Give a role its own list when it needs something else, such as a cheaper model for research or reviews.
3. **Test** a configuration with the flask button, or `radar models test <configuration>`. It runs one small task that needs a tool call. Tool calls are what tend to break on local models.

```sh
radar models                     # what's switched on, who runs what, what's held
radar models key openrouter      # connect a provider through pi (paste the key; it isn't shown)
radar models enable pi/openrouter/deepseek/deepseek-v4-pro
radar models disable claude/subscription/opus --effort max
radar models route '*' claude/subscription/opus pi/openrouter/deepseek/deepseek-v4-pro
radar models budget pi/openrouter --month 50
radar models server add ollama --url http://127.0.0.1:11434/v1 --model qwen3-coder:30b:65536
```

Radar reads the same list when it picks models for tasks. It also sees what each configuration has cost and how its code has done at review here. It chooses only among what you've switched on, and it can't switch anything on itself. If its own connection hits a limit mid-conversation, it carries on with its next configuration and tells you. [Models](MODELS.md) has the details.

## 7. Steer the work

- **Talk to a running worker.** `radar tell <ticket> "…"` reaches the worker after its next step, without stopping it. So does the box on a running ticket's page. `radar peek <ticket>`, or the same page, shows what it's doing.
- **Follow-ups are proposals.** When a worker finds more work and files it, the new ticket waits in the backlog for the lead, labelled `proposed`. Only the lead and you put work on the queue.
- **Keep work local.** Set `--land local` on a ticket, an epic, a lane or the whole repo. Its work is never pushed and opens no PR. It waits in review, and `radar trunk land <ticket>` puts its commits on its trunk. When it's all in, `radar trunk push-fast-forward <trunk>` and `radar trunk open-pr <trunk>` send it out as one PR.
- **Other git hosts.** Connect a Forgejo or Gitea server with `radar forge add`, or on the **Git hosts** page. Radar follows its PRs the same way as GitHub's. `radar forge hook` makes Radar react to them at once.
- **Services for tests.** `radar repo services <repo> compose`, or `radar repo step`, starts a repo's services for each checkout. The agent waits for their health check.
- **Choose which PRs get worked on.** The **Pull requests** page lists every PR Radar follows, with a switch for each and one for all. Radar still follows a PR that's switched off, but spends nothing on it (`radar pr shepherd off <pr>…`).
- **Machines.** The **Machines** page shows each machine: what it has, what's running on it, and its own worker cap and labels. A ticket labelled `needs:gpu` runs only on a machine labelled `gpu`.

## 8. Add a worker machine

Another computer on your network, or one you reach by Tailscale, can run workers too. It uses its own checkouts, test services and model logins. This machine keeps the queue, the lead, the UI, your credentials and the forge (your git host). You don't need Proxmox. Any machine that runs Node, git and an agent CLI will do.

**On this machine (the hub):**

```sh
radar machine add box       # prints a join code, good for 10 minutes
radar hub                   # if Radar isn't running; `radar` opens it in a tab once a machine is added
```

The code carries this machine's address and its certificate's fingerprint. If the other computer reaches this one by another name, such as a Tailscale name, set that first: `radar patch config config --hubUrl https://<name>:7421`. The hub listens on port 7421 (`hubPort`). Allow it through your firewall.

**On the worker machine:** install Radar (step 2), git, and the harnesses you want it to run (step 1). Log each one in, and give pi its keys. Then:

```sh
radar node join radar1.…    # the code from the hub
radar node run              # keep it running (a terminal tab, tmux, Herdr)
```

`radar machine list` on the hub shows it connected, with the agents it has. From then on, the conductor hands it work in two cases:
- This machine is full, or switched off for work. `radar patch machine local --enabled false` sends everything to other machines.
- A ticket needs a label only that machine has.

You watch and steer its workers as usual. `radar peek`, `radar tell` and the ticket page show its steps and output.

What runs where:
- **On the worker machine:** the checkout, the agent, Radar's guardrails on every tool call, and its logins. The checkout is a clone of this machine's repo, fetched through the hub.
- **On the hub:** the queue, the review gate and the PR, your vault and the forge. A connection that needs a key from the vault, such as an API key, gets it for each run. Nothing else from the vault leaves this machine.
- The worker's branch comes back to this machine when the worker hands back. So landing, stacking and PRs work as for any ticket.
- A worker machine that goes quiet loses its claims when their leases run out, after 5 minutes. The work goes back on the queue.

`radar machine remove box` revokes it.

## Change Radar's character

Radar's identity is three small files and a voice, all in `~/.radar`. Each file overrides the app's default of the same name:

| File | What it is | Who gets it |
|---|---|---|
| `soul.md` | Who Radar is, in a few lines | every agent |
| `persona.md` | Radar's full character: how it thinks, what it cares about, what it won't do | only when Radar talks with you (the lead, the interviewer) |
| `stance.md` | How it disagrees | every agent |
| the `radar` voice | How it sounds, once you make one (`radar voice describe radar "…"`, then `radar voice show radar`) | only when it talks as itself |

Workers don't get the persona or the voice. They get their task, which keeps their starting context small. `radar context --role lead` shows exactly what Radar starts a conversation with, and how many tokens each part costs.

## Write in your voice

A voice is a named writing profile, for you, your company or a character. You can make one in three ways:

```sh
radar voice learn me ~/exports/my-messages.txt   # from things you've written (.txt, .md, or .jsonl of {"text": …})
radar voice describe brand "Plain, warm, confident. Short sentences. Never hypes."   # from a description
radar patch voice me --card '{"do": ["lead with the point"], "dont": ["exclamation marks"]}'   # by hand
```

Then write with it, edit the result, and teach the voice from your edits:

```sh
radar write "Tell the team the new release is out; ask for feedback by Friday" --voice me
# edit ~/.radar/documents/dr-xxxx.md however you like, then:
radar draft finish dr-xxxx                     # your changes become examples and lessons for the voice
radar voice tune me --before old.md --after mine.md   # or paste back any edit you made elsewhere
```

## Documents and decks in your style

A style is one design-token file. Copy the default and change its colours and fonts:

```sh
cp "$(npm root -g)/radar-agent/defaults/styles/radar.tokens.json" ~/.radar/styles/mine.tokens.json   # from source: defaults/styles/
radar render plan.md --style mine                 # a document
radar render plan.md --style mine --as slides     # the same markdown as a deck: slides split on ---
```

Output goes to `~/.radar/documents/`. Each file is a single self-contained HTML page. Open it in a browser, or print it to PDF.

## Troubleshooting

Run `radar doctor` first. It checks your tools, disk budget, checkouts and leases, and says how to fix each problem.

| Symptom | Fix |
|---|---|
| `radar: command not found` | Installed with npm: the `bin` folder inside `npm prefix -g` isn't on your PATH. Add it and open a new terminal. From source: run `pnpm add -g link:$PWD` in Radar's folder. If pnpm says its global bin directory isn't in PATH, run `pnpm setup` and open a new terminal, or run `source ~/.zshrc`. Or run `node bin/radar.js` directly. |
| `pnpm link --global`: unexpected argument | pnpm 10+ dropped that form. Use `pnpm add -g link:$PWD`. |
| `ReferenceError: Temporal is not defined`, or `radar init` says Node is too old | Install Node 26 (step 1) and check `node --version`. |
| `no agent harness found` | Install a harness (step 1). |
| A ticket never starts | Run `radar show <id>`. The ticket may be blocked, deferred after a failure, or parked in backlog after three failures, with the error shown. `radar status <id> todo` puts it back on the queue. |
| "all N slots are busy" | The repo is at its pool size. The ticket starts when a checkout frees up. To raise the size, run `radar repo set my-app --pool 4`. |
| A slot is `broken` | `radar doctor --fix` repairs clean ones. If one has uncommitted changes, look at it first. `radar pool` shows its path. |
| An agent was blocked from doing something | `radar logs --level warn` shows every denial and why. The rules are in [SECURITY.md](../SECURITY.md). |
| Disk budget refused a checkout | Free some space, or lower `budget.minFreeGiB` in `radar patch config config --budget …`. |

Still stuck? [Open an issue](https://github.com/radar-agent/radar/issues/new/choose) with the output of `radar doctor`.
