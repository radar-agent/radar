# Plan: the documentation site

Status (2026-11-30): phase 0 done; phase 1's site and most of phase 2's pages built. The open questions from the first draft are answered (section 9); the scope is cut to a small launch, and the code work that the docs depend on is treated as product work in its own right. The host framework is React Router, not Next.js (section 5). Each phase updates this file as it lands.

**Built so far** (branch `docs/site`):
- `site/`: Fumadocs 16.19.8 on React Router 8.5.3, its own pnpm root, in Radar's palette (dark by default), with the landing page, per-page social images (Takumi), static search, `llms.txt`, `llms-full.txt` and a `.md` for every page.
- The nine launch pages in `docs/site/`, written against the code as it is today (Herdr still required, `npm install` ahead of the first release). The CLI reference is `radar help` and the config reference comes from the `Config` type's doc comments: the stand-ins until product work 3 and 4.
- `scripts/docs/generate.ts` (the harness list, the reference, the per-harness quickstarts, the static files from `assets/`), `scripts/docs/check-snippets.ts`, `site/scripts/postbuild.ts` (clean `.md` URLs, `404.html`, the sitemap, and checks on links, anchors and `llms.txt`), `.github/workflows/docs.yml`.
- Product work 2 (`radar init --harness`) and the release step of product work 5 (`scripts/release.ts`, `.github/workflows/release.yml`); 0.1 was published by hand, once (npm stages only a package that exists). Since then a release is a pull request that bumps the version (`node scripts/release.ts patch`, or a prerelease: `0.2.0-beta.1`, then `beta`, `rc`), then the workflow, run on `main`: it stages the version on npm through trusted publishing (no token in CI), on `latest` or, for a prerelease, on its own dist-tag (`beta`), tags it and drafts the GitHub release, and a maintainer approves it on npm with 2FA. The same workflow stages a snapshot of `main`, `radar-agent@next`, on request. Product work 8 (placement) landed separately.
- Phase 2's pages: Running Radar (one page with install, start and stop, files, network, security, uninstall), the seven per-axis guides, Models, the records reference (from `radar schema --json`), the glossary, the changelog page (from `CHANGELOG.md`), the two recipes, and the four internals pages (generated from their files; links into `docs/plans/` go to GitHub). `check-snippets.ts` also parses every configuration in `radar models` commands.

**What phase 0 settled:**
- React Router's prerender writes resource routes as files: `llms.txt`, `llms-full.txt` and every `/llms.mdx/….md`. Pages listed in the prerender are built whether or not anything links to them (the per-harness quickstarts).
- Fumadocs' `Tabs` always selects a tab, so the harness selector is our own small component (`HarnessTabs`), sharing the choice through `localStorage` and keeping every variant in the static HTML.
- Pages outside the site folder (`docs/site/`) need `resolve.dedupe` for the packages their compiled MDX imports.
- The site is served with `html_handling: drop-trailing-slash` (pages are `docs/x/index.html`, links have no slash).

**Still to verify on the first deploy:** previews on the free plan, the `_headers` content types, the custom domain.

The goal: a site at **radar-agent.dev** that gets a new user from nothing to an agent fixing a bug in front of them in under five minutes, then shows the way to more complex setups without promising anything the code doesn't do. Agents read it as much as people do, so every page is also plain Markdown at a stable URL, and one page is written for an agent setting Radar up on a person's behalf.

The tool is called **Radar** everywhere; `radar-agent` is only its npm package name.

Everything below was checked against the code at `d62dc62` and against Fumadocs' and Cloudflare's own documentation on 2026-11-30 (sources at the end).

## 1. What the code says, and where it changes the brief

1. **Radar is not a background service.** It runs in named Herdr tabs (`radar` opens them; `radar stop` closes them), with no daemon, launchd or systemd unit. Two things listen on ports: the web UI (`uiPort`, 7420, 127.0.0.1 only, token-protected) and the hub (`hubPort`, 7421, TLS on every interface, only when worker machines are used).
2. **Herdr is a hard prerequisite today** (`src/onboarding/onboarding.ts` fails `radar init` without it). It's the biggest obstacle in the five-minute path. **Decided: make it optional** (section 7, product work 1). The worker-machine runner already runs workers as child processes, so most of the code exists.
3. **The package isn't on npm yet.** The README says "Not on npm yet? Install from source", while `docs/GETTING-STARTED.md` says `npm install -g radar-agent`. **Decided: publish before the site launches.**
4. **The first visible result needs no git host.** `radar demo` makes a local repo in `~/.radar/demo`; the agent fixes it on a local branch and nothing is pushed. **Decided: GitHub stays out of the quickstart**; the first-repo tutorial adds it.
5. **Self-hosted forges.** Forgejo and Gitea pull requests are followed like GitHub's, behind the forge interface (`src/forge/`). GitLab isn't yet: it can only receive pushes.
6. **Placement on worker machines matched only the harness** (confirmed in review). A route to `pi/ollama/…` could go to a machine that had pi but no Ollama server. Fixed in `ab4f462`: placement now checks the whole configuration against the machine (its harness, its login or key, a server that has the model).

## 2. The axes, and what each supports today

### Harness

From `ADAPTERS` in `src/harness/registry.ts`. All four are first-party native adapters with a hard veto on tool calls.

| Harness | Install and log in | Connections | Tested how today |
|---|---|---|---|
| Claude Code (`claude`) | `claude`, then `/login` | `claude/subscription`, `claude/api` | Unit tests through fakes; live runs |
| pi (`pi`) | `npm i -g @earendil-works/pi-coding-agent`, `pi auth login` | 15 hosted providers (`PI_PROVIDERS`), plus servers you run | Unit tests; live run 2026-11-30 |
| Codex (`codex`) | `npm i -g @openai/codex`, `codex login` | `codex/subscription`, `codex/api`, `codex/openrouter` | Adapter tests in `test/harness-registry.test.ts`; live end to end on OpenRouter |

**Support labels.** **Tested in CI** is earned only by passing the real-model CI job (section 6) for a month. **Maintained** means first-party and live-tested by hand. **Community** is reserved for adapters others maintain. All four start as **Maintained**, and stay there until the real-model job runs; it may not run right away.

### Model provider (the connection)

| Option | Works with | Notes |
|---|---|---|
| A subscription | Claude Code (Claude plan), Codex (ChatGPT plan) | The simplest path. Can't run in CI (a person's login). |
| A hosted API key | Claude Code (Anthropic), Codex (OpenAI, OpenRouter), pi (15 providers) | Keys go in Radar's vault (`radar secret set`) or pi's own file (`radar models key`). Hosted catalogs start switched off: you pick models (`radar models enable`). |
| A server you run (Ollama, LM Studio, llama.cpp, vLLM) | **pi only** | `radar models server add` (`SERVER_PRESETS` in `src/harness/offers.ts`). |

### Git host

| Option | What works | Needs |
|---|---|---|
| None (work stays local) | Everything up to review; `--land local` and `radar land` put commits on a local trunk | Nothing |
| Any git remote, push only (Forgejo, Gitea, GitLab, a bare repo) | Branches pushed on review or done (`radar repo set … --push-remote --push-on`) | A remote that accepts your credentials |
| GitHub | Pushing, plus PRs opened, followed and worked to merge (`prWatch`, `prPowers`, `prOpen`, `prShepherd`, `prReviews`, `postReviews`) | `gh auth login` |

Per repo: one Radar can have a GitHub repo and a Forgejo repo side by side.

### Machines

| Option | State |
|---|---|
| One machine | The default. The docs say **"macOS; Linux should work"** until someone runs the quickstart on Linux. Windows unsupported. |
| A hub and worker machines | Built (`radar machine add`, `radar hub`, `radar node join`, `radar node run`), tested between two homes on one Mac and live with one agent, not across real machines. Placement bug above. `radar node run` has no service unit. |

### Combinations the docs must not promise

- PRs on a self-hosted forge.
- A local model through Claude Code or Codex.
- A configuration on a worker machine that lacks its server or login (until the placement fix lands).
- Private package registries configured on the hub reaching a worker machine (`radar deps` there uses its own).
- The privacy switch with a subscription, unless the connection is marked "I've checked" (`radar models privacy`).
- With several harnesses installed and none chosen, `auto` silently prefers pi, then Claude Code, then Codex (product work 2 fixes this).

### Ordering between guides

Only one real constraint: the worker-machine guide must say what's set on the hub (routes, the catalog, switches, the vault, the forge) and what's set on each worker (harness logins, local model servers, private registries).

## 3. Where the plan departs from the brief (agreed in review)

1. **GitHub is out of the quickstart.** The demo needs no git host.
2. **The changelog stays hand-written.** `CHANGELOG.md` explains changes to users in plain language; commit subjects don't. Each change adds its own file to `changes/`, and the release step (product work 5) folds them and *Unreleased* under a version, tags, publishes and makes the GitHub release from that section, and the site renders the file.
3. **"Five minutes" starts after the prerequisites.** Node 26 and a logged-in agent (and no longer Herdr) come first, shown as a checklist with one command each.
4. **A small launch.** Nine pages, not twenty. Every page is something to keep true in a project that changes weekly.
5. **The code work comes first and is product work.** Herdr-less runs, the command table and the config schema are worth doing for Radar itself; the docs are one of their consumers.

## 4. Sitemap

URL paths are under `https://radar-agent.dev/docs`. Priority: **M** launch, **S** soon after, **L** later. "(gen)" means generated from code at build time.

**The sidebar today** (each folder's `meta.json` is the source of truth; this is the shape, not a copy): Introduction, then collapsible sections, each a folder with an icon: Getting started (Quickstart, which stays at `/docs/quickstart`, choose your setup, your first repo, setting Radar up for someone), Core concepts (how Radar works, models, security), Using Radar (talk to Radar, the inbox, the web UI, memory and rules, roles), Automation (workstreams, autonomy and holds, the review gate, pull requests, keeping work local), Integrations (GitHub, self-hosted git, hosted and local models, several harnesses, tools and services), Scaling up (checkout services, worker machines, usage and insights), Recipes, Operating Radar (running it, troubleshooting), Reference (generated, plus the glossary and the changelog) and Internals (generated). Page titles are short names, as the sidebar shows them; each page's `##` headings are its "On this page" pane. The tables below are the launch plan, kept for its reasoning; some paths have moved since.

### Launch (M): nine pages

| Page | Kind | Purpose |
|---|---|---|
| `/docs` (Introduction) | Explanation | What Radar is in a paragraph, the demo transcript, why it's different, and three doors: quickstart, choose your setup, how it works |
| `/docs/quickstart` | Tutorial | Install to an agent fixing a bug in front of you, with a harness selector |
| `/docs/quickstart/claude-code`, `/pi`, `/codex` | Tutorial | The same page for one harness: a stable URL for links and agents |
| `/docs/getting-started/choose-your-setup` | Explanation | The ladder from one machine to many, what each step adds, which guide gets you there, what isn't supported yet |
| `/docs/getting-started/first-repo` | Tutorial | Add your own repo, file two tickets with a blocker, review and approve the work, then connect GitHub and see a PR open |
| `/docs/concepts/how-radar-works` | Explanation | The mental model: you, the lead, the conductor, tickets, workers, the pool, the policy engine, harnesses and providers. **The diagram** |
| `/docs/operating/troubleshooting` | How-to | By symptom: "command not found", "no agent harness found", "a ticket never starts", "all N slots are busy", "an agent was blocked", "held: usage limit" |
| `/docs/reference/cli` (gen) | Reference | Every command, generated from the command table |
| `/docs/reference/config` (gen) | Reference | Every setting, generated from the config schema |
| `/docs/getting-started/agents` | How-to | For an agent setting Radar up for a person (below) |

The ninth, **Setting up Radar (for agents)**, is the one page added in review. Your users will often ask Claude Code to install and configure Radar. llms.txt lets an agent read the docs; this page tells it what to do:

- the exact commands, in order, with the output that means each worked (`radar init --no-meet --harness <name>`, `radar demo`, `radar doctor`, `radar now`);
- safe defaults it may apply by itself (one machine, the harness's default model, no push remote, `prPowers: none`);
- what it must ask the person first: which harness and repos, whether to push or open PRs, any spending or paid model, the privacy switch;
- what it must never do: put a key in the conversation or a command line (the person runs `radar secret set` themselves), edit `~/.radar/config.json` by hand instead of `radar patch config`, turn on `prPowers` or `postReviews` without asking.

It's linked first in `llms.txt`, and its commands are checked and run in CI like the quickstart's.

Security stays in `SECURITY.md` until the Running Radar page exists, linked from the introduction and troubleshooting.

### Soon after (S)

| Page | Kind | Purpose |
|---|---|---|
| `/docs/operating/running-radar` | How-to and reference | One page with sections, split when they grow: install and upgrade; starting and stopping (with and without Herdr, `radar stop`, work in progress); files and logs (`~/.radar`, the database, `radar logs`, the pool, trash); network (ports 7420 and 7421, what goes out); security (summary, linking `SECURITY.md`); uninstall |
| `/docs/integrations/github` | How-to | Push branches and have Radar open and follow PRs: `gh auth`, `push_remote`, `prPowers`, `prOpen`, the shepherd switch |
| `/docs/automation/land-locally` | How-to | Keep work off any remote: `--land local`, lanes, `radar land` |
| `/docs/integrations/hosted-models` | How-to | Add an API key, switch models on, set a role's list |
| `/docs/integrations/local-models` | How-to | Ollama, LM Studio, llama.cpp or vLLM through pi; test a tool call; route a role to it |
| `/docs/integrations/multiple-harnesses` | How-to | A second harness, a role's list with fallback, a usage limit falling through |
| `/docs/integrations/self-hosted-git` | How-to | Forgejo, Gitea, GitLab or a bare repo: PRs on Forgejo and Gitea; on GitLab or a bare repo, push branches and land locally, said up front |
| `/docs/scaling/worker-machine` | How-to | Join code, firewall, `radar node run`, labels and placement, what lives where. After the placement fix |
| `/docs/concepts/models` | Explanation | The four layers: harness, connection, model, effort; switches; fallback; how the lead chooses |
| `/docs/reference/records` (gen) | Reference | `radar schema --json`: every record type, its fields and who may set them |
| `/docs/reference/glossary` | Reference | Run, round, hold, probe, configuration, connection, proposal, shepherded, from AGENTS.md |
| `/docs/changelog` (gen) | Reference | `CHANGELOG.md`, stamped by the release step |
| `/docs/recipes/solo-github` | Recipe | One machine, a subscription first with a hosted fallback, PRs on GitHub |
| `/docs/recipes/private-local` | Recipe | One machine, pi on a local model, the privacy switch on, nothing leaves the machine |
| Internals | Explanation | `docs/ARCHITECTURE.md`, `docs/MODELS.md`, `docs/ROADMAP.md`, rendered from the files, never copied |

**The plans stay in the repo only.** They name a personal setup and work in progress. The four internals pages link to plans in five places; the site rewrites those links to the files on GitHub, so nothing from `docs/plans/` is published and no link breaks.

### Later (L)

Tutorials (teach it how you work; steer a running worker), guides (spending caps, privacy, secrets, private registries, services, voices and styles, profiles), reference (harnesses and providers, roles, environment variables, configurations syntax), concepts (tickets and runs, the checkout pool, the review gate and PRs, hub and workers, memory and learning, pushback).

**Held:** the self-hosted fleet recipe (a hub, worker machines with a local model, a self-hosted forge) waits for the forge interface, so it can include PRs on Forgejo.

### The quickstart, step by step

Shared steps, with small harness blocks (◆):

1. **Before you start**: Node 26, git, and ◆ your agent installed and logged in (`claude` then `/login`; `pi auth login`; `codex login`). Each with one check command and what it prints.
2. **Install Radar**: `npm install -g radar-agent`.
3. **Check your setup**: ◆ `radar init --no-meet --harness <name>`, with the expected ✓ lines.
4. **Make the demo**: `radar demo`.
5. **Watch it work**: `radar`. Without Herdr, the conductor runs in this terminal and each worker's steps stream into it, prefixed with the ticket (the exact form is open question 1). The transcript is shown, with the agent's own words marked as varying by model.
6. **Approve it**: `radar show <id>`, `radar status <id> done`, then `radar pool` showing one checkout reused.
7. **Stop**: Ctrl-C, or `radar stop`.
8. **Next**: choose your setup, or your first repo. A note: install Herdr for a tab per agent.

The only per-harness difference is install, login and the `--harness` flag, so the quickstart has no product gap of its own once product work 1, 2 and 5 are done.

### "Choose your setup"

1. **Try it**: one machine, your agent's default model, the demo. → Quickstart
2. **Your code**: your repo, kept local or pushed to GitHub with PRs followed. → First repo, GitHub, Land locally
3. **Your models**: API keys, more models, fallback across harnesses. → Hosted models, Multiple harnesses
4. **Off the cloud**: a local model server, a self-hosted git server (push only). → Local models, Self-hosted git
5. **More machines**: worker machines, placement by label. → Worker machine
6. **Complete setups** → the recipes

Each rung lists what isn't supported yet (section 2). At launch the guides it points to don't exist yet; until they do, each rung links to the section of `docs/GETTING-STARTED.md` on GitHub that covers it, and the page says so.

## 5. Technical setup

### Host framework: React Router 8, prerendered with `ssr: false`

Fumadocs runs on Next.js, React Router, TanStack Start, Waku and Astro, and each can build fully static. Its framework docs are now generated per host, so React Router, TanStack Start and Astro each have their own pages for llms.txt, search, type tables, Mermaid and static deploys, at near parity with Next.js. Being "the most documented" no longer favours Next.js, which was the reason the first draft chose it.

**React Router**, from Fumadocs' `react-router-spa` template (`ssr: false` and a `prerender()` that lists every page), served from `build/client`:

- **The same toolchain as the web UI.** `packages/web` is Vite 8, React 19.3 and Tailwind 4.3; the official `examples/react-router-spa` uses exactly those. Whoever maintains the UI already knows how the docs build, and the docs can share the UI's Tailwind setup and design tokens.
- **The full Fumadocs UI**: the same layouts, Tabs and page actions as on Next.js.
- **A mature framework with no pre-release dependencies.** React Router 8.5 is the Remix line.
- **Its one gap is already handled.** React Router can't serve `/docs/x.md` beside the page `/docs/x`, so Fumadocs puts each page's Markdown at `/llms.mdx/docs/x.md`, the same as Next.js's static export. The copy step below makes the clean URL anyway.

Not chosen:

| Host | Why not |
|---|---|
| Next.js 16 (`output: 'export'`) | Works, and has the most Fumadocs-on-Cloudflare examples in the wild; but it's a second build system beside the UI's Vite, with heavier builds, and the same `.md` gap. **The fallback** if the spike fails on React Router |
| TanStack Start | Clean `.md` URLs for free, but its static output depends on Nitro, which is a release candidate, and its prerender finds pages by following links, which misses exactly the hidden per-harness quickstart pages unless each is listed by hand |
| Astro | The simplest llms setup, with clean URLs; but `@fumadocs/astro` is 0.3, the whole docs layout is one React island (so no saving in JavaScript), and Fumadocs' link-validation guide isn't in its Astro docs |
| Waku | The youngest of the five; nothing to gain over React Router |

What a static build loses on any host (Markdown by `Accept` header, the MCP server, Ask AI) each has a static substitute below or isn't needed.

Pin every `fumadocs-*` package and `react-router` to exact versions and upgrade them together, monthly, in one PR.

### Outside the workspace

The site has its own lockfile and is **not** a member of the pnpm workspace, so contributors to Radar never install the site's dependencies, `pnpm check` and `ci.yml` don't change, and the site can use its own TypeScript version (a separate fix for the TS 7 question). `site/` carries its own `pnpm-workspace.yaml`, which makes it its own root (or is installed with `--ignore-workspace`; the spike picks one). Its dependencies' install scripts are allowed in that file, not in the root's `onlyBuiltDependencies: []`.

The site never imports Radar's code. Generators that do live in the repo's own `scripts/docs/`, run on Node 26 with no dependencies (Node runs the TypeScript as is), and write JSON and MDX into `site/.generated/`.

```
site/                           the docs app: own package.json, lockfile, pnpm-workspace.yaml, TypeScript
  vite.config.ts                React Router, fumadocs-mdx and Tailwind plugins
  react-router.config.ts        ssr: false; prerender(): every page, /llms.txt, /llms-full.txt, /llms.mdx/…, /api/search, /404
  source.config.ts              collections: `docs` (../docs/site), `internals` (the four files)
  app/routes.ts                 the docs page, the llms.txt, llms-full.txt and llms.mdx/* resource routes, the search loader
  app/components/               HarnessTabs, Harness, Output (expected output), Diagram
  scripts/postbuild.ts          after build: build/client/llms.mdx/docs/x.md → build/client/docs/x.md
  .generated/                   (gitignored) what scripts/docs/ writes
  wrangler.jsonc                assets only: directory ./build/client, not_found_handling: 404-page
scripts/docs/                   no dependencies; run by Node 26 from the repo root
  generate.ts                   CLI and config reference, records, harnesses, changelog, quickstart variants
  check-snippets.ts             every radar command and config block in the docs still exists and is valid
  run-quickstart.ts             runs a quickstart variant (or the agents page) in a scratch RADAR_HOME
docs/site/                      the pages (MDX), with meta.json for order
docs/ARCHITECTURE.md, MODELS.md, ROADMAP.md               rendered as internals
docs/plans/                     repo only
```

### Build and deploy

GitHub Actions builds (generation needs Node 26 and Radar's code); Cloudflare serves.

- `.github/workflows/docs.yml`, on PRs touching `docs/**`, `site/**`, `scripts/docs/**`, `src/**`, `CHANGELOG.md`, `changes/**`, `SECURITY.md`, `README.md`, and on pushes to `main`:
  1. `node scripts/docs/generate.ts`, `node scripts/docs/check-snippets.ts`
  2. in `site/`: `pnpm install --frozen-lockfile`, `pnpm build` (its `postbuild` step), link check
  3. on a PR: `wrangler versions upload --preview-alias pr-<n>` and a comment with the preview URL; on `main`, `wrangler deploy` to `radar-agent.dev`. (Cloudflare's newer `wrangler preview` would do the same; the spike picks whichever works on the free plan.)
- Workers static assets: 20,000 files and 25 MiB per file on the free plan, far more than needed. `drop-trailing-slash` serves each prerendered page from its `index.html`; `404-page` serves a prerendered `404.html` (React Router writes no 404 page of its own, so the prerender list includes one, and `__spa-fallback.html` is not used); a `_headers` file sets `text/markdown` on `*.md`.
- Fork PRs get the build and every check but no preview: the deploy needs a token that fork PRs don't receive.
- GitHub Pages remains the fallback (the same `build/client`, a base path, `.nojekyll`); it has no PR previews.
- No analytics.

### Search, dark mode, deep links

- Search: Fumadocs' built-in engine (now ZBSearch) in static mode. A prerendered loader at `/api/search` returns `server.staticGET()`, which writes the index at build, and `useStaticSearch()` searches in the browser, with no outside service. Fine at this size.
- Dark mode and heading anchors are Fumadocs defaults.
- Every `Tab` in our components sets `keepMounted`. Since Fumadocs 16.12, inactive tabs aren't mounted by default, so their headings would be missing from the HTML; with it, every variant is in the static HTML, and a hash pointing into a closed tab opens it.

### The harness selector

`<HarnessTabs>` wraps Fumadocs' `Tabs` with `groupId="harness"`, `persist` and `keepMounted`; authors write one `<Harness name="…">` block per harness.

- **Order and default:** Claude Code's tab first, then pi, then Codex, and **none selected** until the reader picks. Before a choice, each harness block shows all three variants stacked under labels, so the page works without a choice and without JavaScript. Fumadocs' `Tabs` expects a default; if it can't start empty, `HarnessTabs` is our own small component on Fumadocs' tab primitives, keeping the same `groupId` storage. The spike settles this.
- **Shared and persisted:** `groupId` shares the choice with every `HarnessTabs` on the site, `persist` keeps it in `localStorage`.
- **The list comes from the code:** `generate.ts` writes `harnesses.json` from `ADAPTERS` (name, label, install line, support label). The build fails if a `<Harness name>` isn't an adapter, or a selector lacks a block for one.
- **A stable URL per variant:** `generate.ts` writes `quickstart/<harness>.mdx` with each selector reduced to that harness. These are ordinary pages with their own HTML, `.md` and `llms.txt` entry; hidden from the sidebar; visiting one stores that harness so the rest of the site follows.
- Other pages' `.md` output keeps every variant under a label ("**With pi:**").

### Agent-readable output

Native in Fumadocs (`llms()` from `fumadocs-core/source`, `includeProcessedMarkdown: true`):

- `/llms.txt`: the agents page first, then every page, with the quickstart variants listed by harness.
- `/llms-full.txt`, and one per section.
- A Markdown file per page. React Router puts it at `/llms.mdx/docs/<page>.md` (it can't match a path beside the page, and the clean-URL middleware needs a server); `postbuild.ts` copies each to `/docs/<page>.md`, so the clean URL works on any static host. If React Router doesn't write resource routes as files during prerender (implied by Fumadocs' setup, not stated by React Router), `scripts/docs/` writes `llms.txt`, `llms-full.txt` and the `.md` files itself from the same source. Each page links it with `<link rel="alternate" type="text/markdown">`.
- Page actions: `MarkdownCopyButton` ("Copy as Markdown") and `ViewOptionsPopover` (open in Claude, ChatGPT…), pointed at the clean URL.
- Generated reference renders to Markdown tables, so it reads as `.md` too.

### The diagram

Fumadocs' Mermaid guide renders in the browser, which leaves the diagram out of the HTML and the `.md`. Instead the Mermaid source lives in `docs/site/diagrams/`, `generate.ts` renders it to light and dark SVGs, the page shows the SVG, and the `.md` carries the Mermaid source.

### Generated reference

| Page | Source |
|---|---|
| CLI | The command table (product work 3): one section per group, every argument and flag with its type, description and who may run it. If the table slips past launch, the stand-in is `radar help` output embedded verbatim |
| Config | The config schema (product work 4): type, default, allowed values, description per setting; also published as a JSON Schema at `/schema/config.json` for editors |
| Records (S) | `radar schema --json` |
| Changelog (S) | `CHANGELOG.md` |

Generated files are never committed. Every setting a guide mentions links to its anchor (`/docs/reference/config#prpowers`); `check-snippets.ts` fails on an anchor that doesn't exist.

## 6. Keeping it correct

### Checks

| Check | How | Blocking |
|---|---|---|
| Build | generate, then `react-router build` | Yes |
| Internal links and anchors | `next-validate-link` (despite its name, Fumadocs documents it for React Router too) | Yes |
| External links | lychee, weekly, plus a non-blocking PR annotation | No |
| Commands in docs | Every `radar …` line in a `sh` block is parsed against the command table: unknown command or flag fails | Yes |
| Config in docs | Every `json` block tagged `config` is validated by the config schema | Yes |
| TypeScript in docs | The few TS samples are `<include>`d from real source by `#region`, so `pnpm typecheck` compiles them | Yes |
| Quickstart and agents page | `run-quickstart.ts` with fake harnesses (below) | Yes, on changes to `src/**` or those pages |
| Prose, spelling | Vale with a small style and Radar's vocabulary; cspell | Warnings, until quiet for a month |

### Verifying each quickstart variant

1. **Every PR (free):** `run-quickstart.ts` takes the commands from a variant and runs them in a scratch `RADAR_HOME`, with a fake `claude`, `pi` or `codex` on the PATH replaying a recorded session (read the file, edit it, run the test, `radar done`), and the worker run as a child process, with no Herdr. It checks Radar's own output against the page's expected-output blocks after normalising ids, times and costs. The agents page runs the same way.
2. **Real models (when the budget starts, $10 a month):** weekly, on release, and on changes to `src/harness/<name>.ts`: the real harness from npm on a cheap model with keys in repository secrets (pi and Codex on OpenRouter, Claude Code on an Anthropic key, since a subscription can't run in CI), spend capped per run. A month of passes earns **Tested in CI**; two failures in a row remove it and open an issue. Until then every harness is **Maintained**.

### Recipes

| Recipe | Built from | Verified by |
|---|---|---|
| Solo on GitHub | Quickstart, First repo, GitHub, Hosted models, Multiple harnesses | Snippet checks; the PR flow against the GitHub fake the incident replays use (`test/sim.ts`); a manual run on a sandbox repo before each release |
| Private and local | Quickstart, Local models, Land locally | In CI, real pi against a small fake OpenAI-compatible server that scripts tool calls (it proves the wiring, not a model's quality); a manual run on llama.cpp before each release |
| Self-hosted fleet | Held for the forge interface | Containers in CI (a hub, two nodes, a Forgejo), plus manual runs on real machines |

Recipes link to the guides' steps in order and add only the glue between them.

### When a code PR must update the docs

The rule, added to AGENTS.md and CONTRIBUTING: a PR updates the docs in the same PR when it changes anything a user types or sees (a command or flag, a setting or default, a record field, a harness, connection or provider, a port, path or file Radar creates, or output a page shows as expected).

Enforced mostly by machine: generated reference is rebuilt from code; `check-snippets.ts` fails on a command, flag or setting that's gone; `run-quickstart.ts` fails when expected output changes. A **docs-impact** job compares the PR's base and head (`radar help --json`, `radar schema --json`, the config schema) and fails, listing the pages that mention the changed names, if any changed and nothing under `docs/` or `CHANGELOG.md` did; a `no-docs` label overrides it. The PR template's "Docs updated" line points at the site.

### Versioning

Not yet. Two triggers:

1. **The first npm release** (before launch): production builds from the latest release tag, and `main` deploys to a `next` preview alias with a banner, so the site never describes features users can't install.
2. **The first breaking release that leaves users on an old version** (realistically 1.0): one deployment per major on its own subdomain, with a version switcher.

### The README

About 60 lines, nothing that can drift: logo, tagline, badges; the first paragraph; the demo transcript; install (four commands, then a link to the quickstart for Claude Code, pi or Codex); links to the docs, choose your setup, how it works, security, contributing, changelog; license. "Why Radar is different" and "What it does" move to the introduction; the commands table to the CLI reference; the FAQ to the introduction and troubleshooting.

`docs/GETTING-STARTED.md` loses what the launch pages cover (install, the demo, the first repo, troubleshooting) and points to the site for them. The rest (teaching it, models, steering, worker machines, voices and styles) stays there until its guide exists, then moves. There's never a second copy of a section.

## 7. Product work (the code first)

Done before launch, in this order, because each changes what the quickstart says:

1. **Herdr optional.** Without Herdr, `radar` runs the conductor in this terminal and starts workers as child processes (the launcher the worker-machine runner already uses), streaming each worker's steps prefixed with its ticket. `radar lead` and `radar inbox` run in other terminals; the web UI shows live workers. With Herdr installed, nothing changes. `radar init` stops requiring it and mentions it as the way to get a tab per agent. CI uses the same launcher.
2. **`radar init --harness <name>`**, and when several harnesses are installed and none is chosen, ask instead of silently preferring pi.
3. **A command table.** Commands are one file each under `src/cli/commands/` (listed in `commands/index.ts`), each with its own help lines, which `radar help` lays out (`src/cli/help.ts`), but flags are still read by hand in each command, which commands an agent may run is regex rules in `src/policy/policy.ts`, and which run on the hub from a worker machine is a separate list (`FORWARDED` in `src/node/hub.ts`). One table, each command declaring its arguments, flags with types, description, group, and who may run it (the person, the lead, a worker, a worker on another machine), drives parsing, `radar help`, `radar help --json` for the lead, the policy's command rules, `FORWARDED` and the docs. A new command can't be forgotten in any of them.
4. **A config schema.** `Config` is a type, `DEFAULT_CONFIG` holds defaults and `validate()` in `src/lib/config.ts` is a hand-written chain of checks: three places to change per setting. One declarative table (key, type, default, allowed values, description, check) drives validation, `radar schema config --json`, the JSON Schema and the docs.
5. **Release step and npm publish.** Version bump, changelog stamping, tag, `npm publish` with provenance from CI, GitHub release from the changelog section. Then publish 0.1.
6. **Fake `claude`, `pi` and `codex` executables** that replay a recorded session, built on `test/fakes.ts`.

Soon after launch:

7. **An inventory of what Radar creates outside `~/.radar`** (keychain entries for the vault on macOS, the Herdr workspace, anything written into a harness's directory), for the uninstall section; ideally `radar uninstall --dry-run`.
8. **The placement fix**: done (`ab4f462`).
9. **User-facing environment variables listed in one place**, apart from internal ones (`RADAR_TICKET`, `RADAR_EPOCH`, `RADAR_RUN_TOKEN`…).

Later: a service unit for `radar node run` (launchd and systemd), and the forge interface, before the fleet recipe.

## 8. Phases

### Phase 0: the spike (about two days)

A throwaway branch with `site/` outside the workspace, from Fumadocs' `react-router-spa` template and the current Fumadocs, built static on Node 26, deployed to a Cloudflare preview alias on the free plan. It must show:

- its own lockfile and install scripts working without touching the root;
- `/llms.txt`, `/llms-full.txt` and every `/llms.mdx/….md` written as files by the prerender, then copied to clean URLs and served as `text/markdown`;
- a hidden per-harness quickstart page prerendered (it's in the prerender list, not reached by links);
- a selector that starts with no tab chosen, shared, persisted and `keepMounted`;
- static search;
- a 404 page served for an unknown path, and trailing slashes behaving with `drop-trailing-slash`;
- a generated reference rendered as Markdown.

If React Router fails any of these in a way the template can't fix, switch to Next.js with `output: 'export'`; the rest of this plan holds for either.

### Phase 1: product work 1–6, then the launch

- Product work 1–6, in order (section 7).
- The site: the nine launch pages, the deploy workflow with previews, search, dark mode, llms.txt, llms-full.txt and `.md` for every page, page actions, `radar-agent.dev`.
- Checks: build, internal links, commands and config in docs, the quickstart and agents page with fake harnesses.
- The README trimmed; GETTING-STARTED trimmed to what the site doesn't cover.
- AGENTS.md and CONTRIBUTING gain the docs rule; AGENTS.md's table gains the site.

### Phase 2: the axes

- Product work 7–9.
- The S pages: Running Radar, the guides, models, records, glossary, changelog, the two recipes, the four internals pages.
- The docs-impact job; Vale, cspell and lychee as warnings.
- The real-model job, when the budget starts.
- The site built from the latest release tag.

### Phase 3: the long tail

- The L pages, splitting Running Radar as its sections grow.
- The fleet recipe and the self-hosted git guide's PR section, once the forge interface exists.
- Versioned deployments, at the trigger in section 6.

## 9. Decisions and open questions

Decided in review:

| Question | Answer |
|---|---|
| GitHub in the quickstart? | No |
| npm before launch? | Yes |
| Name and domain | Radar, at `radar-agent.dev`; `radar-agent` is only the npm package |
| Recipes | Solo on GitHub and private and local; the fleet recipe waits for the forge interface |
| Herdr | Optional |
| Harness selector | Claude Code's tab first, none selected |
| Internals | ARCHITECTURE, MODELS and the roadmap on the site; the plans in the repo only |
| Real-model CI | $10 a month, possibly not right away |
| Linux | "macOS; Linux should work" until someone runs the quickstart there |
| Analytics | None |

Still open:

1. **What `radar` looks like without Herdr.** The proposal in product work 1 is one terminal for the conductor and every worker's steps, prefixed by ticket, with the lead and inbox in other terminals. Is that right, or should `radar` without Herdr open only the lead and leave workers to the web UI and `radar peek`?
2. **What the agents page lets an agent decide.** The proposal: it may install, run `init`, the demo and `doctor` unasked; it asks before adding a repo, any push or PR setting, any paid model or key, and the privacy switch. Too strict, or not strict enough?

## 10. Risks

1. **Fumadocs moves fast.** Breaking minors arrive every few weeks (16.12 stopped mounting inactive tabs; 16.17 removed search hooks). Exact pins, one monthly upgrade PR that has to pass every check, documented APIs only.
2. **The product work is most of phase 1.** The command table touches every command and the policy; it needs its own tests (every command in the table, the policy's decisions unchanged for every existing command) before the docs rely on it. If it slips, the CLI reference launches from `radar help` output and the site isn't held for it.
3. **The product changes weekly.** Generated reference, snippet checks and the quickstart run absorb most of it; the docs rule and the docs-impact job catch the rest.
4. **Harness CLIs change under us.** Until the real-model job runs, a changed login flow is found by a user. The labels say "Maintained", not "Tested in CI", for that reason.
5. **Expected output that shows a model's words never matches exactly.** Only Radar's own lines are checked.

## Sources

- Fumadocs (read 2026-11-30, `fumadocs-core` and `fumadocs-ui` 16.19.8, `fumadocs-mdx` 15.6.4): frameworks and static builds, https://fumadocs.dev/docs and `/docs/next/deploying/static`; search, `/docs/next/search/orama`; llms.txt and Markdown, `/docs/next/integrations/llms`; tabs, `/docs/ui/components/tabs`; includes, `/docs/mdx/include`; collections, `/docs/mdx/collections`; Mermaid, `/docs/next/markdown/mermaid`; versioning, `/docs/next/navigation`; link validation, `/docs/next/markdown/validate-links`.
- Fumadocs per host (read 2026-11-30): `/docs/{react-router,tanstack-start,astro}/integrations/llms`, `/docs/{react-router,tanstack-start,astro}/search/orama`, `/docs/headless/search/orama#static-export`, `/docs/astro/manual-installation`; examples `examples/react-router-spa` and `examples/tanstack-start-spa` in fuma-nama/fumadocs.
- React Router 8.5.3 pre-rendering: https://reactrouter.com/how-to/pre-rendering. TanStack Start static prerendering: https://tanstack.com/start/latest/docs/framework/react/guide/static-prerendering
- Next.js static exports (the fallback): https://nextjs.org/docs/app/guides/static-exports
- Cloudflare Workers: limits, https://developers.cloudflare.com/workers/platform/limits/; configuration and HTML handling, https://developers.cloudflare.com/workers/wrangler/configuration/ and https://developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/; previews, https://developers.cloudflare.com/workers/configuration/previews/ and https://developers.cloudflare.com/workers/previews/
- Not verified yet (phase 0): React Router writing resource routes as files during prerender; Workers previews on the free plan; `_headers` content types on Workers static assets; whether Fumadocs' `Tabs` can start with none selected.
