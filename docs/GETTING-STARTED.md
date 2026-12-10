# Getting started

About ten minutes from nothing to an agent fixing a bug in front of you, then pointing Radar at your own code.

- [1. Install what Radar needs](#1-install-what-radar-needs)
- [2. Install Radar](#2-install-radar)
- [3. Your first run: the demo](#3-your-first-run-the-demo)
- [4. Your own repo](#4-your-own-repo)
- [5. Teach it how you work](#5-teach-it-how-you-work)
- [6. Choose your models](#6-choose-your-models)
- [7. Steer the work](#7-steer-the-work)
- [8. Add a worker machine](#8-add-a-worker-machine)
- [Make Radar yours](#make-radar-yours)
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

**Which harness?**
- **Claude Code** uses your Claude subscription (or an Anthropic API key). Install it from [claude.com/claude-code](https://claude.com/claude-code) and sign in once by running `claude`.
- **pi** runs any model provider (Anthropic, OpenAI, Google, local models…): `npm i -g @earendil-works/pi-coding-agent`, then `pi auth login`.
- **Codex** uses your ChatGPT plan (or an OpenAI or OpenRouter key): `npm i -g @openai/codex`, then `codex login`.
- **Grok Build** uses your Cursor plan (Grok, Claude, GPT and Gemini models) or a Grok subscription: `curl -fsSL https://x.ai/cli/install.sh | bash`, then `grok login --device-auth` (choose to sign in with Cursor).

With more than one installed, Radar prefers pi, then Claude Code, then Codex, then Grok Build. Choose one with `radar init --harness claude` (or `pi`, `codex`, `grok`).

## 2. Install Radar

```sh
npm install -g radar-agent
radar init
```

The npm package is called `radar-agent` (`radar` was taken); everything else, including the command, is Radar.

From source instead (before the first release, or to hack on it). If you've never installed anything globally with pnpm, run `pnpm setup` once and open a new terminal, so pnpm's global folder is on your PATH:

```sh
git clone https://github.com/radar-agent/radar && cd radar
pnpm install          # TypeScript for development, and TypeBox: Radar's one runtime dependency (its database contracts)
pnpm add -g link:$PWD # a global `radar` that runs this checkout: your edits take effect immediately
radar init
```

(`radar` runs `dist/` instead of `src/` once there is one: `pnpm build` makes it. Delete `dist/` to run your edits again.)

`radar init` creates `~/.radar`, where your config, memory and work live (Radar never writes into its own folder). It then checks everything in step 1, with a fix for anything missing:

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

**The get-to-know-you.** Say yes and you're talking with Radar. It asks what you're working on, what you want help with first, how you like to work and what you never want done. It decides what to ask; you can stop at any point, or say "just get me going" and it sets up the demo. What you tell it becomes a short profile (`radar get note me`) that every agent starts with, and any standing rules you confirm ("never add AI attribution to commits") apply from the first ticket on. Run `radar meet` again whenever you like: it remembers what it knows and only asks about what's new. Skip it with `radar init --no-meet`.

## 3. Your first run: the demo

```sh
radar demo
radar
```

`radar demo` makes a tiny project in `~/.radar/demo` with a bug (`sum` subtracts) and a failing test. It files two tickets: **Fix the failing test**, and **Document the fix**, which is blocked until the first is done.

`radar` opens Radar's Herdr workspace. In it:
- the **radar** tab is where you talk to Radar: ask it to plan work, file tickets, research something or explain what it knows;
- the **conductor** tab picks up the ready ticket, leases a checkout and opens a new tab for it;
- the **ticket's tab** shows the agent working, one line per step (`▸ Bash npm test`, `▸ Edit sum.js`), then its summary. It ends with `radar done`, which hands the work back for your review;
- the **inbox** tab lists what waits on you, the **ui** tab opens the web UI, and the **logs** tab shows everything every Radar process does.

Then:

```sh
radar show rd-xxxx           # what it did, its handoff note, its branch
git -C ~/.radar/demo log --oneline radar/fix-failing-test   # the branch: a few words of the title
radar status rd-xxxx done    # approve it: the blocked ticket becomes ready, and starts in the same checkout
radar pool                   # one checkout, reused for both tickets
radar usage                  # what it cost
```

### Stopping Radar

Ctrl-C stops only the tab you're in. To stop everything Radar started, run `radar stop` from any terminal (or the radar tab). The conductor stops first, so nothing new starts; then the workers. Any ticket that was in progress goes back to todo, its uncommitted work saved as a WIP commit on its branch and its checkout returned to the pool. Then Radar's own tabs close. Tabs you opened yourself in the workspace stay open. `radar stop --server` also stops Herdr, which closes every workspace. `radar` brings everything back.

### Secrets

Radar keeps credentials (API keys and tokens for the services it uses, private package registries) in a vault: your keychain on macOS, or `~/.radar/vault.env` (readable only by you) elsewhere. Agents never get them. Radar reads a value only when it acts for them, and its guardrails refuse every command that would print one.

```sh
radar secret set LINEAR_API_KEY          # type it at a hidden prompt (never on the command line: shell history)
op read op://Work/Linear/key | radar secret set LINEAR_API_KEY       # or pipe it in
radar secret set LINEAR_API_KEY --ref op://Work/Linear/key           # or point at 1Password, read each time
radar secret import ~/old-project/.env   # move a .env's keys in (prints names only)
radar secret list                        # names, where each lives, the last four characters, when last used
```

Agents also start without your shell's environment. They get paths, locale and toolchains, but not the tokens your `.zshrc` exports. `radar doctor` lists what they don't get. A variable a tool genuinely needs can be passed by name: `radar patch config config --agentEnvPass MY_TOOL_HOME`. If a stored secret ever shows up in an agent's output, Radar says so in `radar now` and asks you to replace it.

### Tools from other services (MCP)

The lead can use any service that has an MCP server: Linear is built in (`radar secret set LINEAR_API_KEY`), and you connect anything else yourself, without waiting for a Radar update:

```sh
radar mcp add notion                     # Notion's hosted server (OAuth)
radar mcp login notion                   # sign Radar in once, for every harness it runs on
radar mcp add notion --secret NOTION_MCP_TOKEN    # or, on Business/Enterprise, an MCP token from the vault
radar mcp add wiki --url https://wiki.example.com/mcp --secret WIKI_TOKEN [--header X-Api-Key]
radar mcp add files --command "npx -y some-mcp-server" --secret FILES_KEY   # a local server; FILES_KEY is its env var
radar mcp                                # each one, who it's for, and whether it works
radar services set notion --access read  # only its reading tools (the policy refuses the rest); off to drop it
```

A secret is read from the vault each time the agent connects, never written into a config or the agent's environment. Each server goes to the lead unless you name other roles (`--roles lead,coder`). Everything an agent changes through it is recorded (`radar events`). Claude Code, Codex and pi get every server (Codex and pi reach a hosted one through `radar mcp-proxy`, which adds the secret to each request; pi needs `radar mcp login` for an OAuth server). Grok Build gets none of them yet.

## 4. Your own repo

```sh
radar repo add ~/code/my-app --pool 3 --install "pnpm install --frozen-lockfile --prefer-offline"
```

- `--pool 3` means at most three agents work on this repo at once. Radar creates checkouts as they're needed, up to three, and reuses them from then on.
- `--install` runs in a checkout only when your lockfile changes. Your `node_modules`, build caches and `target/` stay between tickets.
- If the repo is on GitHub and the GitHub CLI is logged in (`gh auth login`), Radar pushes a ticket's branch and opens its pull request once the review passes. To keep a repo's work on local branches instead: `radar repo set my-app --land local`. To also push branches when work is handed back: `radar repo set my-app --push-remote origin --push-on review`.

File work and let it run:

```sh
radar new "Add rate limiting to the API" --repo my-app --priority 1 \
  --brief "Token bucket per API key; 429 with Retry-After" --accept "tests cover the 429 path"
radar new "Document the rate limits" --repo my-app --blocked-by rd-xxxx
radar ready     # what can start now, best first
radar           # the conductor starts what's ready, up to your limits
```

Not code? Give the ticket a role: `--role researcher` (answers with sources, changes nothing), `--role writer` or `--role analyst`.

## 5. Teach it how you work

Radar treats what you say according to how you mean it:
- **A ruling** is a standing rule ("from now on, always run the linter before committing"). Radar asks you to confirm what it covers, then records it, and every agent working in that scope follows it.
- **A suggestion** ("maybe use zod here?") is weighed on its merits. Radar says if it would do otherwise, and why.

You can also record a ruling directly:

```sh
radar create journal --type ruling --title "Linting" \
  --rule_statement "Run the linter before every commit" --rule_domain code --rule_scope repo:my-app
```

It learns from your edits too. Every time you change what an agent produced (a draft, or code on its branch before you close the ticket), the difference is recorded. `radar sleep` turns those edits into **candidate** rules, and `radar digest` shows you the ones with enough evidence to propose. Nothing becomes a rule until you accept it: `radar patch rule ru-xxxx --status accepted`.

`radar search "<words>"` finds anything Radar knows. `radar get rules --status accepted` shows what every agent is told.

## 6. Choose your models

Every agent runs on a **configuration**: a harness (Claude Code, pi, Codex or Grok Build), a connection (your Claude subscription, an API key, a server you run), a model, and an effort. Open the **Models** page in the UI, or use `radar models` in the terminal.

1. **Switch on what Radar may use** ("What Radar may use"). Claude Code and your own servers are on. Hosted catalogs (OpenRouter's hundreds of models) start off: search and switch on the few you want. Turn off any effort level a model shouldn't use, such as `max` on Opus. Give a connection a spending cap per day, week or month: it warns, or holds the connection when reached. Your provider's own limits still apply, and Radar holds a connection when it reports one.

   Each model is marked by whether its provider may train on what it's sent: **not trained on**, **your setting** (a Claude or ChatGPT plan, where your account's privacy setting decides), **may train**, or **terms unknown**. Turn on **Never use models that may train on my code** and only the safe ones run; on OpenRouter, Radar then asks for providers that don't train on every request (through pi). Once you've turned training off in an account, mark its connection "I've checked" (`radar models privacy` shows where each stands).
2. **Choose who runs what** ("Who runs what"). Give the default (every role) a list, best first. A second and third entry on another connection mean a usage limit never stops the work: when one is held, roles fall through to the next. Set roles that need something else, such as a cheaper model for research or reviews.
3. **Test** a configuration with the flask button (`radar models test <configuration>`). It runs one small task that needs a tool call, which is what tends to break on local models.

```sh
radar models                     # what's switched on, who runs what, what's held
radar models key openrouter      # connect a provider through pi (paste the key; it isn't shown)
radar models enable pi/openrouter/deepseek/deepseek-v4-pro
radar models disable claude/subscription/opus --effort max
radar models route '*' claude/subscription/opus pi/openrouter/deepseek/deepseek-v4-pro
radar models budget pi/openrouter --month 50
radar models server add ollama --url http://127.0.0.1:11434/v1 --model qwen3-coder:30b:65536
```

The lead reads the same list, with what each configuration has cost and how its code has fared at review here, and chooses among what you've switched on. It can't switch anything on. If its own connection hits a limit mid- conversation, it carries on on its next configuration and tells you. [Models](MODELS.md) has the details.

## 7. Steer the work

- **Talk to a running worker.** `radar tell <ticket> "…"`, or the box on a running ticket's page, reaches the worker after its next step without stopping it. `radar peek <ticket>` (or the same page) shows what it's doing.
- **Follow-ups are proposals.** What a worker finds and files waits in the backlog for the lead, labelled `proposed`. Only the lead and you put work on the queue.
- **Keep work local.** `--land local` on a ticket (or an epic, a lane, or the whole repo) means it's never pushed and opens no PR. It waits in review, and `radar trunk land <ticket>` puts its commits on its trunk. When it's all in, `radar trunk push-fast-forward <trunk>` and `radar trunk open-pr <trunk>` send it out as one PR.
- **Other git hosts.** Connect a Forgejo or Gitea server (`radar forge add`, or the **Git hosts** page) and its PRs are followed like GitHub's; `radar forge hook` makes Radar react to them at once.
- **Services for tests.** `radar repo services <repo> compose` (or `radar repo step`) starts a repo's services for each checkout, and the agent waits for its health check.
- **Choose which PRs get worked on.** The **Pull requests** page lists every PR Radar follows, with a switch for each and for all. One that's off is still followed but costs nothing (`radar pr shepherd off <pr>…`).
- **Machines.** The **Machines** page shows each machine: what it has, what's running on it, and its own worker cap and labels. A ticket labelled `needs:gpu` runs only on a machine labelled `gpu`.

## 8. Add a worker machine

Another computer on your network (or reachable by Tailscale) can run workers: its own checkouts, test services and model logins, while this machine keeps the queue, the lead, the UI, your credentials and the forge. Proxmox isn't needed: any machine that runs Node, git and an agent CLI will do.

**On this machine (the hub):**

```sh
radar machine add box       # prints a join code, good for 10 minutes
radar hub                   # if Radar isn't running; `radar` opens it in a tab once a machine is added
```

The code carries this machine's address and its certificate's fingerprint. If the other computer reaches this one by another name (a Tailscale name, say), set it first: `radar patch config config --hubUrl https://<name>:7421`. The hub listens on port 7421 (`hubPort`); allow it through your firewall.

**On the worker machine:** install Radar (step 2), git, and the agents you want it to run, logged in (Claude Code, pi with its keys, Codex, Grok Build). Then:

```sh
radar node join radar1.…    # the code from the hub
radar node run              # keep it running (a terminal tab, tmux, Herdr)
```

`radar machine list` on the hub shows it connected, with the agents it has. From then on the conductor hands it work when this machine is full or switched off for work (`radar patch machine local --enabled false` sends everything there), or when a ticket needs a label only it has. You watch and steer its workers as usual: `radar peek`, `radar tell` and the ticket page show its steps and output.

What runs where:
- **On the worker machine:** the checkout (a clone of this machine's repo, fetched over the hub), the agent, Radar's guardrails on every tool call, and its logins.
- **On the hub:** the queue, the review gate and the PR, your vault and the forge. A connection that needs a key from the vault (an API key) gets it per run; nothing else of the vault leaves this machine.
- The worker's branch comes back to this machine when it hands back, so landing, stacking and PRs work as for any ticket. A worker machine that goes quiet loses its claims when their leases run out (5 minutes), and the work comes back to the queue.

`radar machine remove box` revokes it.

## Make Radar yours

Radar's identity is three small files and a voice, all in `~/.radar` (each overrides the app's default of the same name):

| File | What it is | Who gets it |
|---|---|---|
| `soul.md` | Who Radar is, in a few lines | every agent |
| `persona.md` | Radar's full character: how it thinks, what it cares about, what it won't do | only when Radar talks with you (the lead, the interviewer) |
| `stance.md` | How it disagrees | every agent |
| the `radar` voice | How it sounds, once you make one (`radar voice describe radar "…"`, then `radar voice show radar`) | only when it talks as itself |

Workers don't get the persona or the voice: they get their task, which keeps them lean. `radar context --role lead` shows exactly what Radar starts a conversation with, and how many tokens each part costs.

## Write in your voice

A voice is a named writing profile: you, your company, a character. Make one in any of three ways:

```sh
radar voice learn me ~/exports/my-messages.txt   # from things you've written (.txt, .md, or .jsonl of {"text": …})
radar voice describe brand "Plain, warm, confident. Short sentences. Never hypes."   # from a description
radar patch voice me --card '{"do": ["lead with the point"], "dont": ["exclamation marks"]}'   # by hand
```

Then write, edit, and teach:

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

Output goes to `~/.radar/documents/`. Each file is a single self-contained HTML page: open it in a browser, or print it to PDF.

## Troubleshooting

Run `radar doctor` first. It checks your tools, disk budget, checkouts and leases, and says how to fix each problem.

| Symptom | Fix |
|---|---|
| `radar: command not found` | Installed with npm: the folder `npm prefix -g` names has a `bin` that isn't on your PATH; add it and open a new terminal. From source, in Radar's folder: `pnpm add -g link:$PWD`. If pnpm says its global bin directory isn't in PATH, run `pnpm setup` and open a new terminal (or `source ~/.zshrc`). Or run `node bin/radar.js` directly. |
| `pnpm link --global`: unexpected argument | pnpm 10+ dropped that form. Use `pnpm add -g link:$PWD`. |
| `ReferenceError: Temporal is not defined`, or `radar init` says Node is too old | Install Node 26 (step 1) and check `node --version`. |
| `no agent harness found` | Install Claude Code, pi, Codex or Grok Build (step 1). |
| A ticket never starts | `radar show <id>`: it may be blocked, deferred after a failure, or parked in backlog after three failures (the error is shown). `radar status <id> todo` re-queues it. |
| "all N slots are busy" | The repo is at its pool size; the ticket starts when a checkout frees up. Raise the size: `radar repo set my-app --pool 4`. |
| A slot is `broken` | `radar doctor --fix` repairs clean ones. For one with uncommitted changes, look at it first; `radar pool` shows the path. |
| An agent was blocked from doing something | `radar logs --level warn` shows every denial and why. The rules are in [SECURITY.md](../SECURITY.md). |
| Disk budget refused a checkout | Free some space, or lower `budget.minFreeGiB` in `radar patch config config --budget …`. |

Still stuck? [Open an issue](https://github.com/radar-agent/radar/issues/new/choose) with the output of `radar doctor`.
