# Plan: workstreams, the Docker disk budget, the usage ledger and Insights, and the web UI's look

Status: approved to start (2026-12-01); the budget section (7a to 7e) added the same day from the lead's notes, not yet built. Built: the Docker disk budget; workstreams' model, resolution, rules, conductor, CLI and briefing, with lanes migrated (`src/tasks/streams.ts`); the invariant `stream-reserve-respected` and replays (`test/incidents/streams-*.ts`); the usage ledger's 3a and 3b (`src/usage/`): `run_context`, `requests` and `tool_runs` with their tags, from Claude Code's transcript, for workers and one-shots, `radar usage --by`, `/api/insights/usage` and the invariant `usage-complete`; the web UI's look (5): `radar.tokens.json` takes the docs values, `toThemeCss()` reads the optional roles and `color.chart.1…8` (the dataviz reference hues with Radar's green in slot 6 on light; validated against the card in both modes), and `plot-label`/`plot-grid` are in the web UI's CSS; the first part of 1b (`src/ui/work.ts`, `/api/graph?scope=`, `/api/streams`, `/api/streams/<name>`, the web UI's `WorkGraph`, `Graph` and `Stream` pages): the live work graph (React Flow, ELK in a Web Worker, epics as boxes, layout only on shape changes, chain highlight, critical path, filters, a list by depth on a phone) replaces the Blockers page; each stream's page has its counts and reserve, progress, roles, agents now, a timeline and usage; the sidebar lists the streams and the board filters by one; `color.status.*` is in the style. Built 2026-12-03, from dsh's Fleet Monitor, team workspace and Multi-Agent Fleet view: machine health (`src/machines/vitals.ts`: each node's poll carries its CPU, memory, disk, load, uptime, Docker's disk and its prunes; the hub samples itself; one row per machine with an hour of one-a-minute points), shown on the Machines page as tiles that filter, a sortable searchable table or cards, and rows that expand into sparklines, prunes, runs and settings; a running agent's live context (`src/usage/live-context.ts`: from Claude Code's and pi's streams, one row per run, fenced by its epoch, gone on release), so the agents' context bars are live; the fleet (`src/ui/fleet.ts`, `/api/fleet?stream=&range=`): lanes per agent on one clock with Radar's delegations as arrows, and each worker's tokens, steps and context; each stream's page as its team (Radar as captain, one line when nothing waits on you; a progress bar per ticket; workers by role, failed and waiting first, with their tickets grouped by who handed them out; the dependency graph beside them), its agent network and its lanes; and the worker panel (`/api/workers/<id>/panel`), with its configuration, machine, context, last step, PR, live output and a box that messages it, the same for a worker on another machine. Not yet: the work graph's side panel's runs, usage and actions; Radar's own context live (it shows its last ledger request); a context bar split by category; Codex's live context (its stream doesn't report its requests); and the agent network on a home page (`AgentNetwork` takes `scope: "all"` for it).

Insights (2026-12-03), items 1 to 4 of "Next, in order": `src/usage/insights.ts` folds the ledger, `run_context` and the event log into one shape for any scope, served at `/api/insights?scope=…&since=…` (scope keys stream, repo, role, config, machine, epic, ticket, run, kind, day; `since` today, 7d, 30d or all; a bad scope is a 400), tested in `test/insights.test.ts` and `test/ui.test.ts`. The web UI's Insights page (`packages/web/src/pages/Insights.tsx`, the cards in `components/Insights.tsx`, Recharts through shadcn's Chart, lazy-loaded) has the filters in its URL, the KPI row, tokens by day by class, the 8-week heatmap (a CSS grid), composition and timing rings with ≈ on estimates, rankings that add a filter when clicked, the waste card and a "what the ledger doesn't record" list; Activity's usage cards moved there. A ticket's page has its runs (a picker, current context against the catalog's window, the timing strip, the context timeline in Total, Delta, Duration, Throughput and Cache modes with compaction, round, review and jump markers); a stream's page has the same cards scoped to it. `radar usage --by waste` and the waste card are one fold (7e). Live updates refresh Insights at most every 30 seconds. Gaps, shown as such in the UI rather than guessed: no harness reports where it auto-compacts, so the context bar has no hatched headroom (`compactAt` is null); rules are recorded as one `run_context` section per run, so the rules ranking is by repo and role, not per rule; setup steps (install, checkout) aren't timed, so "slowest" lists programs and the strip's setup is claim-to-first-request; time to first token is missing where a harness doesn't report it; review findings show as one gate marker with its blocking count, not one per finding; rounds on cancelled checks weren't recorded as such before 7a, so "re-ran checks" is a round with a `pr_rerun` and no push, and "no commits" also counts rounds that only replied to a review (73 in the live log on 12-03); the ticket lifecycle's phases (queued, setup, agent, review, rounds, waiting on you) aren't in the timing ring because `phases(ticket)` isn't built. Not yet: the epic page's cards. The stream's lanes per agent and machine health have since been built (see the paragraph above).

Where tokens and time go, in detail (2026-12-03, after dsh's Context Insights and a session's Context panel; method from the open-source dsh-context):
- **Built, measured.** Each request's total and classes, its time and time to first token, and each tool call's time and outcome, as before. Reasoning output (Claude Code's `thinking_tokens`) goes in `requests.o_reasoning`. Skill loads (a Read of a file under a `skills/<name>/` folder, a `cat`/`head`/`sed` of one, or a Skill tool) go in `tool_runs.skill`. Radar's own session (the lead, on Claude Code) is folded from its transcript (`src/usage/lead.ts`: `foldLead`): incrementally (only settled requests, deduplicated by session and start time), idempotently, every two minutes from the conductor and before `radar usage` reports. Its rows have no ticket, and its session is in `job_runs` (`lead-session`) and on its `run_context` rows. `/api/insights?scope=session:<id>` draws it like a run, and `/api/insights/runs` lists a scope's costliest runs.
- **Built, estimated (≈).** Each request's window by category (`requests.c_system … c_answers`, `src/usage/categories.ts`). The Claude fold measures each part at 4 characters a token plus 4 per block, from dsh's `estimate`. The system prompt and tool schemas come from the transcript's `prompt_snapshot`. Radar's sections are moved out of the system prompt and the first message using that run's `run_context`. The parts are then scaled to the request's reported context by largest remainder, from dsh's `anchoredParts`, so they add up exactly. Output is split into reasoning (exact where reported), answers and tool-call arguments (`o_calls`), from dsh's `billedParts`. Time: generating time split by those output shares (≈), with time to first token and tool runs measured and overhead the rest. Tokens per second only over requests at or under 1000/s, dsh's plausibility bound. Auto-compaction is a harness capability (`autoCompact`: Claude reads `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`); without it, the point is the fullest window seen before a compaction on the same configuration (`compactSource: "observed"`).
- **Built, UI.** The six KPI tiles with cost, the heatmap by runs or tokens, Token stats and Timing stats as donuts with two-column legends, What each role starts with (or spends per run), side-by-side rankings (stream and repo, skill loads, tool calls, command executions), and a run's Current context, Context timeline (a stacked area by category, Step or Turn, Total or Delta, markers as badges, and an aligned lane for duration, throughput or cache instead of a second axis), request detail and timing strip. Everything highlights on hover and opens more on click or Enter, and Escape closes it (`packages/web/src/components/insights/`).
- **Missing.** pi and Codex give no per-category estimate, so their requests stay in one "not split" share, and pre-category rows use the older carry-forward split (the page says what share). A lead on pi or Codex isn't folded. Injected context's breakdown lists Radar's sections, not the repo's CLAUDE.md or each hook's text. Per-rule sizes are still one `rules` section. Subagent requests aren't drawn on the timeline.

**Next, in order (shelved 2026-12-03, behind the issue-tracker work; 1 to 4 then built, see Status).** The ledger has had data since 12-02, enough to build against. The reference images are dsh's Context Insights, Fleet Monitor, a session's Context panel, its team workspace and its Multi-Agent Fleet view; the sections below describe what to take from each.
1. **The Insights page** ("The whole page" below): filters (today, 7 or 30 days; stream, repo, role, configuration, machine; a ranking row adds itself as a filter), the KPI row, tokens by day by class, the 8-week heatmap, the token composition and timing donuts, and the rankings (stream, repo, role, configuration, tool, program, rules by context tokens, slowest steps). One `/api/insights?scope=` that any page can reuse.
2. **A single run on the ticket page** ("What a single run shows"): current context against the window, the context timeline with its modes and markers, the timing strip, and a run picker.
3. **The same cards on a workstream's page**, and its timeline as lanes per agent.
4. **The waste line** (7e).
5. **Machine health** on the Machines page ("Fleet health" under Later, brought forward): status, CPU, memory, disk, Docker's disk, runs now and last heard from, sent in each node's heartbeat. It also answers the wish for a worker machine's own status view.

Each is checked with real data, dark mode, at about 1000px and at phone width.

**Next, after the dsh pass (2026-12-03): what dsh-context has that Radar doesn't yet**, in order of value to the person:
6. **A context browser, read on demand.** Opening a request in a run's view shows what its window held at that step: each block (the system prompt, Radar's sections, each message, each tool call and result) by category, expandable to its text. Nothing is stored ("Storing the context itself" stays not chosen): the panel reads the run's transcript when it opens, the way dsh refolds its log, from this machine's disk or, for a run on a worker machine, through that node over the worker API. A transcript the harness has pruned says so. The values of Radar's known secrets are masked before anything is shown.
7. **A live breakdown for running workers.** Today a worker's categories appear when its run ends (the ledger folds then), so a running agent shows only its total context. Fold its transcript incrementally while it runs, throttled like Radar's own session (`foldLead`), so its context bar, timeline and token stats fill in as it works; a worker machine folds its own runs and sends the rows home with its output.
8. **pi and Codex.** Their requests aren't split by category, and Radar's own session isn't folded when it runs on them. Each adapter reads its own session log (Codex's interactive format was inferred from the headless one and needs a real sample first) and declares what it can split; what it can't stays "not split", as today.
9. **Cost, as a view of the same rows** ("The cost layer" under Later): cost next to tokens in the by-day chart, each request priced by its model and token class, the share of a subscription's limit for subscription runs, and an API connection's remaining balance where its provider reports one.
10. **File activity.** Which files each run read, edited and wrote, from its tool calls' arguments (paths and counts only, never content), per ticket and per repo, and the files many runs keep reading: candidates for a rule, a skill or a split.
11. **Smaller:** a free date range besides Today, 7 and 30 days; dsh's DNA, Adaptive and Overview modes for the context timeline; and, if the person prefers it, duration as a line over the timeline instead of its own lane (the dataviz rules advise against a second axis, so the lane is the default).

*As built, the ledger differs from the plan below in three places.* Requests and tool calls come from the harness's transcript after the run, not its stream: a recorded run with a subagent (`test/fixtures/claude-transcript/`) showed the stream reporting each request's output from its first chunk and missing a subagent request, while the transcript added up to the run's `modelUsage` exactly. So one-shots keep a session (a session id instead of `--no-session-persistence`), and the run's `usage` row now takes `modelUsage`, which counts subagents (the result's own `usage` is the main thread's only). Each table's time column is `at`, so `--since` is one filter. `usage` gained a `session` column, which `usage-complete` matches on. Not built yet: the 90-day roll-up into `usage_daily`, `phases(ticket)`, and the lead's transcript fold with pi and Codex (3c).

The invariant checks checkouts only. A checkout is an object the log names (`slot_leased` records whose it was), but a reserved worker is a count, and checking it from the log would need `maxWorkers` and every stream's settings as they were at each claim. The replays cover the worker accounting instead.

The pieces, in the order they ship. The sections below follow the same order.

1. **Workstreams**: named groups of work with workers and checkouts set aside for them, which only their tickets can use. They ship with each stream's **live work graph**. This is a problem today: long Opus tickets hold the my-app pool while the Catalog trunk and the API stack compete for the same checkouts.
2. **The Docker disk budget**, on its own: a prune when Docker's disk passes a threshold or runs short of free space, checked every ten minutes and on release, on every machine, and no new checkout work while it's short. Built.
3. A **usage ledger**. First, the starting context by section: `compile()` already computes it and throws it away. Then one compact row per model request and per tool run. Every row is tagged, so tokens and time can be broken down by any dimension. `radar usage --by` reads it.
4. After about a week of ledger data, an **Insights page**, with the charts `radar usage --by` showed are worth drawing, plus the per-run view.
5. **The web UI takes the docs site's look.** It's independent and small, so it can go in any gap. The status colours ship with the graph in step 1.
6. **Later**: the cost layer, per-stream budgets, and a fleet health view on the Machines page.

**Three measures, in this order: tokens, then time, then cost.** This is the person's ranking, and every view follows it:

- **Tokens** are how much data goes back and forth. They're what context, rules, tool output and caching change, so they're what gets tuned. Every card shows tokens first.
- **Time** is the resource that can't be recovered. Each view shows it second: model time, tool time, overhead, and a ticket's phases.
- **Cost** is a function of tokens and the model and effort they ran on, so it's derived, never recorded on its own. It's a later layer.

## What we learned from DeepSeek Harness

DeepSeek Harness (`dsh`) is a single-agent harness with a web UI in which everything is a plugin. Its Context Insights page comes from the `dsh-context` plugin. The parts worth copying:

- **One durable log; every number is a fold of it.** dsh's token meter reads the session log, never what's on screen. Totals therefore survive compaction, paging, restarts and failed requests: a request that reported usage and then failed still counts. Its design note says to put the accounting in one owner and let views only render.
- **Exact totals, estimated shares.** The billed total is what the provider reported. The split into system prompt, tool schemas, tool calls, reasoning and answers is a fixed-density estimate (characters / 4), marked "≈". The pinned detail puts the provider's actual numbers next to the estimate. Radar's `tokens()` in `src/context/compile.ts` is the same heuristic.
- **Time is a first-class breakdown**: time to first token, answering, reasoning, tool runs and overhead, as shares of active time.
- **Rankings answer "what do I tune"**: tools by calls, programs run through bash, skills loaded, and projects by tokens. Each row filters the rest of the page.
- **Cache footprint.** Only a compact per-session summary is stored. The details are refolded from the log when a panel opens.

Where Radar differs:

- **dsh's "workspaces" are folders that group sessions.** They don't allocate any resources. Workstreams (below) are closer to what Radar needs, and Radar already has half of them in lanes.
- **dsh's Superagent works on one repo.** Radar works across many repos, so the dimensions that matter are workstream, repo, role, configuration and machine.
- **dsh's Fleet Monitor polls hosts over SSH.** Radar's worker machines already report to the hub, so health can ride the existing heartbeat.

## What Radar has today

- `usage`: **one row per agent run**, written at the end from the harness's final `result`:
  - tokens: input, output, cache read and cache write;
  - cost and duration (`ms`);
  - the run's configuration, connection, effort, role and ticket;
  - the estimated starting context.

  Since 2026-11-27 it holds 2,041 runs and 3.46B tokens. It can't tell what inside a run used the tokens or the time.
- `tool_calls`: every tool call a worker made, as a signature, for the stuck detector: 37k rows in four days, about 9k a day. It has no duration, no result size and no link to a model request.
- **The compiled context's sections.** `compile()` already returns `sections`: soul, stance, the role, rules, memory, skills, the brief and so on, each with its token estimate. They're thrown away after the run starts.
- **The worker's stream.** The worker already reads every line of the harness's stream (`streamCommand().parse`). Claude Code's `stream-json` gives per-request `message.usage`, each `tool_use` and each `tool_result`. Radar uses only the final `result`.
- **The event log** has timestamps for queued, claimed, setup, released, the review gate, rounds and the person's review. Where a ticket's time goes can already be computed without anything new.
- **The lead runs interactively**, so it records no usage at all. Its Claude Code transcript (`claudeTranscript()`) holds every request.
- **Lanes** (`repos.lanes`, `slots.lane`): checkouts a repo sets aside for matching tickets. They're per repo and reserve checkouts, not workers.
- **The review gate and verifiers** run through `runRole` inside the ticket's own run, in its checkout. They don't take a worker.
- **The web UI** (`packages/web`) uses React, shadcn/ui and Tailwind v4. Its colours come from `/theme.css`, which `toThemeCss()` builds from `defaults/styles/radar.tokens.json`. The docs site (`site/app/app.css`) uses the same fonts and the same green, but its palette is more finely tuned.

## Workstreams

### Why lanes aren't enough

A lane belongs to one repo and reserves only checkouts. The person wants to give a project a share of the **workers**, across every repo it touches (including research with no repo), and to keep a slot for the general queue. The my-app pool shows both are needed: three checkouts shared by the Catalog trunk, the API stack and a week of Loans tickets.

### The model

A workstream has:

- `name`, `title`;
- `match`: which tickets are in it, by any of:
  - its epics (and everything under them);
  - a `stream:<name>` label;
  - repos;
  - **base branches**: `base: radar/catalog--trunk` puts every ticket on that trunk in the stream with no labelling. Each trunk has one stream, so this is the usual way to fill one;
- `reserve`: workers only this stream may use. They sit idle if it has nothing ready, unless `lend` is set;
- `checkouts: { <repo>: n }`: checkouts in a repo that only this stream's tickets may lease. This is what keeps the catalog trunk and the design system stack from waiting behind Loans tickets in the same pool. Reserving workers alone wouldn't fix that, because a full pool would still block them;
- `lend` (off by default): when the stream has nothing ready (for example, all its tickets are waiting on you), its idle reserve may run other work. This covers **its reserved workers and its reserved checkouts**, as one switch.
  - A borrowed worker finishes its run and isn't stopped.
  - The reserve comes back when that run ends: the worker when the run is released, the checkout when it's freed.
  - The stream's next ready ticket starts first;
- `cap`: the most workers it may use at once, reserve included. With no cap, it may also use free general capacity;
- `priority`: when two streams compete for general capacity, the higher one starts first;
- later: `machines` (which machines it may run on, through the labels `needs:` already uses) and a token budget.

**What counts against a stream.** A run of one of its tickets takes one of its workers, whatever the role: coder, shepherd round, step-back or researcher. The review gate and verifiers run inside that run (`runRole`, in the same checkout), so they take no worker of their own and count nothing extra against the cap. Their tokens are still tagged with the stream in the ledger.

**General** is the implicit stream for everything that matches none. It gets `maxWorkers` minus the sum of the reserves, and in each repo the checkouts no stream reserves.

**Which stream a ticket is in**, first match wins:

1. the ticket's own `stream`;
2. **a PR round's**: the stream of the ticket whose PR it is. If the PR has no ticket of its own (an external PR, a trunk's PR), its head or base branch matched as below;
3. the nearest epic's stream;
4. a `stream:` label;
5. its base branch;
6. its repo's default;
7. General.

This is the same order `landing()` uses, so the two read alike. Rule 2 matters because the conductor creates shepherd round tickets without an epic or label (`queueRound`), so they would otherwise fall to General. #112's rounds belong in the Catalog stream.

*As built:* the stream is resolved when a ticket is read (`streamOf`), not stored. Storing it would go stale whenever a stream is created or changed, or an epic, label or base moves; resolving costs a few indexed queries per ready ticket per tick. `tickets.stream` holds only an explicit choice (rule 1). The ledger can store the resolved stream on its rows when it ships, since a row records a moment. Title regexes (`match.titles`, what lanes had) sit with labels in rule 4. The CLI is `radar stream [ls] | new | set | rm`, plus the `stream` resource (`radar get|patch stream`).

**Settings Radar refuses**, checked when a stream is created or changed, like lanes today:

- reserves that leave General no workers (`maxWorkers` minus reserves < 1);
- checkout reserves that leave General no checkouts in a repo (that repo's `pool_size` minus reserves < 1), or that reserve more checkouts than the pool has;
- a cap below the reserve.

**Settings Radar warns about**:

- a stream that reserves workers, matches repo work, and reserves no checkouts in those repos. That reserve is **hollow**: a full pool still blocks it. The warning names the repos.

### The conductor

In the start step, before claiming (as now, so there's no claim churn), a ticket in stream S may start if:

- **a worker**: S has an unused reserve, or General has free workers and S is under its cap;
- **a checkout** (for repo work): one of S's reserved checkouts in that repo is free, or a general checkout is.
- A lending stream's idle reserves count as general for that tick.

Ready tickets are still started in the order they have now. A ticket that can't start says why ("catalog: reserve full, cap 3 reached", "catalog: no free checkout in my-app"), like a full pool does today.

### The work graph, per stream

Every stream (and General, an epic, or everything) has a **live work graph**: its tickets as nodes, blockers as arrows, coloured by where each ticket is.

**What it replaced** (built; kept for the reasoning). The old Blockers page was a static SVG:

- tickets go in columns by depth;
- it shows only open tickets that have a relation;
- it can't be panned, zoomed or filtered;
- it never shows what's done, so you can't see a stream's progress.

**What replaces it:**

- **Node colours**, from status tokens added to the theme with the graph (`--status-*`, light and dark):

  | Colour | Statuses |
  |---|---|
  | gray | queued (`todo`, `backlog`) |
  | yellow | being worked on (`in_progress`, a PR round) |
  | blue | waiting on you (`review`, an ask) |
  | green | `done` |
  | red | parked or failed |

  A ticket that is ready now (all its blockers done) gets an outline, so you can tell what will start next.
- **Edges.** Blockers are solid arrows pointing at what gets unblocked. Parent → child is dashed. Epics draw as boxes around their tickets.
- **Live.** The graph refetches on the existing event stream (`useLive`) and only the changed nodes re-render. A node turns yellow when a worker claims it, then green when it's closed, without a reload. Each working node shows its worker's elapsed time and its configuration. A node in a PR round shows the round count.
- **Interactive:**
  - pan, zoom, fit, and drag to rearrange (the positions aren't saved);
  - hovering or selecting a ticket lights its whole chain: what blocks it, transitively, and what it unblocks;
  - **critical path**: the longest chain of unfinished tickets, highlighted on demand. It's what limits when the stream finishes;
  - clicking a node opens a side panel with the ticket, its runs, and its usage (the insights scope set to that ticket), plus actions: block or unblock, requeue, open the PR;
  - filter by status, role or repo, search by title, and a "hide done older than 7 days" toggle so long streams stay readable.
- **Scope.** The graph reads `/api/graph?scope=…`, the same scope as insights (`stream:catalog`, `epic:rd-…`, `repo:…`, or none for everything). It returns every ticket in the scope, done ones included, not just those with relations.

**Node content**, after dsh's team view:

- the short id and the role as a tag (`k3x9qa · coder`);
- the title on two lines;
- a status dot and border in the status colour.

Selecting a node also opens its detail **below** the graph, not only in the side panel: title and status badge, role, configuration, the last outcome or failure reason, and its runs.

**Tools:**

- **React Flow** (`@xyflow/react`): pan, zoom, selection and custom nodes as React components. It sits in the web UI's bundle, not the `radar` package.
- **ELK** (`elkjs`): a layered left-to-right layout that handles nested epic boxes and keeps edges from crossing through nodes. It runs in a Web Worker so a few hundred tickets don't block the page. Dagre is the lighter fallback if ELK's size (about 1.4 MB) is a problem.
- Layout runs only when the graph's **shape** changes (tickets or edges added or removed), not on status changes, so live colour updates don't make nodes jump.

### A stream's page

The layout is borrowed from dsh's team workspace and Fleet tab. The graph is one card on the page, not the whole page.

- **Header**: the stream's name, then counts: tickets, running, waiting on you, done/total, and messages. Also its reserve: workers and checkouts held, in use and lent.
- **Progress**: one segmented bar with **a segment per ticket in the stream**, coloured by status and in graph order, so a red segment is a failed ticket you can click. Below it, the counts by colour, and once the stream is finished, a final line: "10 done · 0 cancelled · 2 failed".
- **Who's on it**: the lead's card first (what it has filed and handed out in this stream). Then one row per role working in the stream (coder, code-reviewer, researcher…), each with:
  - its configuration;
  - a summary line: "3/3 done", or "has failures 7/9";
  - its tickets as small **chips coloured by status**, each opening that ticket.
- **Task dependencies**: the work graph.
- **Agents now** (dsh's Agent Network): the lead and each running worker as a card, with:
  - tokens so far;
  - elapsed time and steps;
  - a **context bar**: how full its window is, coloured by composition, from the ledger's latest request.

  Workers hang under the lead, and reviewers and step-backs under the ticket they're working on. A card pulses while its agent is mid-request. Until the ledger ships, the cards show elapsed time and steps only.
- **Collaboration timeline** (dsh's Cross-Agent Collaboration): one lane per agent on a shared time axis, with markers for:
  - the lead filing or re-briefing a ticket;
  - `radar tell` messages to a worker (`worker_messages`);
  - hand-backs;
  - review findings sent back as a round;
  - asks to you;
  - PR rounds.

  Hovering a marker links its source and target lanes. It answers "who's waiting on whom" for a stream that's stalled. Everything it shows is already in `events` and `worker_messages`, so it needs no new data.
- **Usage**: the insights cards, scoped to the stream, once the ledger ships.

On a narrow screen the cards stack in this order, and the graph becomes a list grouped by depth.

**Checks.** Look at it with a realistic graph: about 60 tickets, three epics, long titles and five running. Check dark and light, at about 1000px and at phone width.

### Lanes become streams

Streams own checkouts from the start, so lanes fold into them in the same release: two ways to reserve capacity would confuse the person and the lead alike.

- Each existing lane becomes a stream with `checkouts: { <repo>: slots }` and the lane's `match` and `pr`.
- `slots.lane` becomes `slots.stream`.
- `lane:<name>` labels keep working as an alias for `stream:<name>`.
- `landing()` reads the stream where it read the lane.

The migration is a database migration plus a config rewrite. A test checks that a repo with two lanes comes out as two streams leasing the same checkouts as before.

### The guards

- **A definition** in AGENTS.md: *Workstream*.
- **Invariant `stream-reserve-respected`**: no ticket outside S took one of S's reserved workers or checkouts unless S lends and had nothing ready.
- **Incident-style replays**, through the real `tick`:
  - two streams and General, with a mixed queue;
  - a shepherd round on a stream ticket's PR, which runs in that stream;
  - a ticket matched only by its base trunk.

### Surfaces

- `radar stream new|set|ls|rm` and `radar new --stream`. `radar stream ls` shows each stream's reserve, use and lending.
- The lead's briefing lists the streams with their running, reserved and queued counts, and the lead files into them.
- A **Workstreams** section in the web sidebar, after dsh's workspace list: each stream with its running and reserved counts, opening its page. The Board can filter by stream.

## The Docker disk budget

Docker's disk has already stopped work: on 2026-12-01 Docker ran out of space, and about 25 GB of build cache and 6 GB more were freed by hand. Docker disk is part of "disk is a hard constraint", so every machine that runs workers keeps it under a budget.

**Built** (`src/pool/docker.ts`), and fixed the same day after the first version didn't hold.

**What went wrong first (2026-12-01).** The first version pruned only past a used-space max, only on a checkout's release, with `--filter until=24h` and `--max-used-space <bytes>`. On Docker 29.9 with the containerd image store, both exited 0 and freed nothing, four times, while 13 to 19 GB was reclaimable (a plain `docker builder prune -f` by hand freed 19.2 GB). And a 35-minute UAT run held its checkout the whole time, so nothing checked while it filled the disk to 0 bytes free and its Postgres couldn't start. Replayed in `test/incidents/docker-full.ts`.

**What went wrong next (2026-12-12).** The build cache sat at 57.6 GB after every prune, with `docker system df` calling 76 MB of it reclaimable. BuildKit marked all 297 records shared, and a prune without `--all` skips shared records; the images that had shared them were long gone. `--max-used-space` and `--reserved-space` freed nothing here either, with or without `--all`. `docker builder prune -af` freed all of it (83.9 GB by then), so the cache step takes `--all`. It deletes build cache only: the next build of each stack runs cold.

**The budget**, in the existing disk budget, in GB:

- `budget.dockerMaxGB` (80): past this used, prune. 0 turns all of Docker's budget off.
- `budget.dockerTargetGB` (60): a prune goes down to this.
- `budget.dockerMinFreeGB` (10): under this free, prune, and **start no work in a checkout on this machine** until there's room. A worker machine has its own Docker, so work can still go there. Runs already going carry on.

The defaults assume a Docker disk of 150 GB or more. On a 97 GB Docker Desktop disk, 80 GB used leaves 17 GB, which one image build can use up between checks: raise the disk (Settings, Resources) rather than the defaults.

**Use** is `docker system df`. **Free** is `df` in a throwaway container (`--network none --pull never`, an image already on the machine, `alpine` and the like first), whose root is on Docker's own disk: the only place the VM's real free space shows. "No space left on device" reads as 0 free; no usable image reads as unknown, which never stops work.

**When:**

- every conductor tick and every worker machine poll, so a long run filling the disk is caught while it runs;
- on a checkout's release (`releaseSlot`), on whichever machine released it;
- when the floor stops work.

All throttled to one check per machine every ten minutes (a cursor in its database), and **detached** (`radar pool docker --prune`): a prune can take minutes. The conductor's floor check reads free space at most once a minute.

**What it prunes, in order**, each with `-f` and no filter or size, stopping once under the target with the floor free:

1. dangling images (`<none>` tags): `docker image prune -f`;
2. all unused build cache: `docker builder prune -f` (not `--all`). The next build rebuilds what it needs.

Each step records what it freed, in the `docker_pruned` event and the log, so a prune that frees nothing shows.

**What it never prunes:** tagged images, volumes, containers. Those may be the person's own work; volumes hold data. Old per-run images a repo's scripts build (my-app's `app-local/*`) are that repo's to clean up.

**Visible.** If Docker is still over or short after pruning, the lead hears it once a day (`docker_over`), with what the prune freed, the free space against the floor, and `docker system df` broken down. `radar pool docker` shows use, free space and the budget; `--prune` prunes now and prints what each step freed.

**Tested** with the fake `docker` in `test/helpers.ts` (`df`, `images` and `run … df` scripted, prunes recorded): nothing under the thresholds; the order and the stop; the floor alone triggers a prune; no filter or size flags; nothing touches tagged images, volumes or containers; the floor stops checkout work, read once a minute, unknown never stops it; the release's and the tick's checks are throttled; the lead's news.

## The usage ledger

### Tables

**`run_context`** ships first, on its own. It holds the compiled starting context of each run, from `compile().sections`:

- one row per section: `ticket, epoch, section, tokens`. Sections include soul, stance, persona, role, rules (with their count), memory, skills index, brief and briefing.
- once `requests` exists, one estimated row for the harness's own part (Claude Code's system prompt and tool schemas): the first request's context minus Radar's sections.

It shows what every run pays before it does anything, including how much rules and the persona add.

**`requests`**: one row per model request. A request is one model call: Claude Code's assistant messages that share a message id are one request, and a retry is a separate request.

```
ticket, epoch          -- the run; null for the lead (then `session`)
session                -- the harness session id (the lead's, or a worker's)
seq                    -- order within the run
parent_tool            -- for a subagent's request, the tool call that started it
at, ms                 -- when it started, how long until its last token
ttft_ms                -- time to first token, when the stream shows it
model
input, cache_read, cache_write, output
context                -- input + cache_read + cache_write: how full the window was
tools                  -- how many tool calls it asked for
compacted              -- 1 if the harness compacted just before it
```

**`tool_runs`**: one row per tool call, from the stream, not the hook. Only the stream sees the result.

```
ticket, epoch, session, request_seq
tool                   -- Bash, Read, Edit, …: the harness's own name
program                -- for a shell call, the first program (git, pnpm, docker), parsed by the policy engine's shell parser
started_at, ms, ok
arg_tokens, result_tokens   -- estimated, characters / 4
```

**Every row carries its tags.** At write time, each `requests`, `tool_runs` and `run_context` row is stamped with:

- `ticket`, `epoch`, `epic` (the nearest), `stream`, `repo`;
- `role`, `config`, `connection`, `model`, `effort`;
- `machine`, `pr`, and `kind`: a first run, a PR round, a step-back, the review gate, or the lead.

The tags are copied onto the row, not joined later, so:

- **history keeps the truth of the moment**: moving an epic to another stream doesn't rewrite last week's tokens;
- **every filter is a plain indexed `WHERE`**: `(stream, at)`, `(repo, at)`, `(ticket, epoch)` and `(role, at)` indexes cover the page.

The tags have one writer, `usageTags(ticket, epoch)`, used by every path that writes rows. A dimension added later (a label, a customer) is one column and one line there.

These rows are numbers only: no prompt text, arguments or output. The content stays in the harness's own transcript, where it already is, so each request costs a few hundred bytes. Tool calls alone run about 9k a day, so with requests it's about 20k rows a day: 3–4 MB. After 90 days, rows roll up into a `usage_daily` table, kept indefinitely.

### Units

The ledger records the four token classes exactly as the provider reports them: input, cache read, cache write and output. No view shows dollars in the first release.

The run-level `cost_usd` that `usage` already keeps stays, because spending caps read it. Nothing new is built on it. `usage` stays as the per-run summary. Holds, spending caps and the Models page keep reading it, so nothing there changes.

### Where the rows come from

- **Workers.** Each adapter's `parse()` returns normalized `request`, `tool_start` and `tool_end` facts alongside `print`. The worker batches them to the hub over the existing worker API (`api.events`, or a sibling `api.usage`), so runs on worker machines are counted the same way. Claude Code goes first. pi and Codex follow, each from its own stream. This follows the rule in AGENTS.md: nothing branches on the harness's name.
- **One-shot roles** (`runRole`: the review gate, verifiers, the ingester) record through the same path.
- **The lead**, after the fact: `foldTranscript(session)` reads its Claude Code transcript from a cursor and adds the requests it hasn't seen. The conductor runs it each minute while the lead is up. The same fold can backfill past worker runs while their transcripts still exist.

**Built since (2026-12-04): every run, and Unattributed.** What's built is in docs/ARCHITECTURE.md ("The usage ledger"). In short: only Claude Code's runs had reached the ledger, so Grok, pi and Codex work was missing from Insights, the lead's Grok sessions after a switch were counted nowhere, inbox questions counted as Radar's session, and a 7-day window set the lead's fortnight against a few days of workers. Now every run reaches it (Grok Build per turn from its usage report, pi and Codex as one `summary` row each, older runs caught up), every row names its harness, every lead start is noted, inbox questions are `oneshot`, a tag Radar can't pin stays NULL and shows as Unattributed (with its share on the page), fresh tokens and cache reads are separate measures, views start where the ledger covers everything, and invariant `usage-attributed` guards it.

### Where time goes

Time comes in two layers:

- **Inside a run**, from `requests` and `tool_runs`: model time (time to first token, then generating), tool time by tool and program, and the gaps between them (overhead).
- **Across a ticket's life**, computed from events, with no new table: queued (ready until claimed), setup (the install and repo steps), agent, review gate, rounds, and waiting on the person (in review until done). It's one function, `phases(ticket)`, used by the CLI and the UI.

### Reading it: `radar usage`

`radar usage` already exists. It grows into:

- `--by`: `role`, `repo`, `stream`, `config`, `tool`, `program`, `section` or `day`;
- `--since`, plus the scope flags (`--ticket`, `--run`, `--stream`, `--epic`, `--role`).

The lead can answer "where did today's tokens go" from it, and publish the answer as an artifact. Each output is also an `/api/insights/*` endpoint for the page.

### Guards

- **Invariant `usage-complete`.** Every released run with a `usage` row has `requests` rows whose tokens add up to it, within 1% (Claude only at first). This catches an adapter that silently stops reporting.

  Before turning it on, a recorded run **that starts subagents** goes through the adapter test. Claude Code's final total may count subagent requests that the main stream reports differently (`parent_tool_use_id`). Subagent requests are rows too (`parent_tool`), and the check compares like with like.
- **A test per adapter**, feeding a recorded stream (real lines, no model call) through `parse()` and checking the rows.

## The Insights page

### One breakdown, any scope

dsh shows the same token and timing cards for one chat as for all of them. Radar does that one level up. The breakdown is **one query and one set of components over a scope**. A scope is any combination of tags, plus a time range:

| Scope | Example |
|---|---|
| a run | `ticket=rd-k3x9qa epoch=2` |
| a ticket | every run, gate and round of it |
| an epic, a workstream, a repo | everything tagged with it |
| a role, a configuration, a machine | "how many tokens code reviewers use on opus@high" |
| everything | the whole page |

`/api/insights?scope=…` returns the same shape whatever the scope:

- totals;
- token composition;
- timing;
- rankings (tools, programs, sections, rules);
- by-day rows;
- for a scope with a single run, its request timeline.

The **Insights page** is that view at the widest scope. The same cards appear on:

- the **ticket page**, scoped to the ticket, with a run picker;
- a **workstream's page**, scoped to the stream;
- the **epic page**, scoped to the epic.

Clicking any ranking row narrows the scope rather than navigating away.

### What a single run shows

What a single run shows, after dsh's per-session Context panel:

- **Current context**: the last request's context against the model's window (from the catalog's context sizes), as a stacked bar by category, with the auto-compaction headroom hatched.
- **Context timeline**: one stacked bar per request, by step or by turn, in Total or Delta mode, with markers for:
  - compactions;
  - rounds;
  - review findings;
  - the biggest jump.

  Its alternate modes are Duration (ms per request), Throughput (tokens per second) and Cache (hit rate per request).
- **Timing strip**: the run's wall clock as one coloured strip of model calls, tool runs and overhead, as dsh draws it.
- **Time to first token** needs Claude Code's `--include-partial-messages` (stream events with `message_start`). The adapter turns it on for headless runs and records `ttft_ms`. A harness that can't report it leaves it null, and the card says so.

### The whole page

The page sits in the sidebar as **Insights**, next to Activity. Activity keeps the log and the development loop. Its usage cards move here, in tokens.

Layout, after the DeepSeek page, with Radar's dimensions:

- **Filters**: Today, 7 days or 30 days; then workstream, repo, role, configuration and machine. Clicking a row in any ranking adds it as a filter.
- **KPI row**:
  - runs;
  - tokens first: the total split into fresh input, cache read, cache write and output; requests; the cache hit rate (cache reads ÷ all input); tokens per finished ticket;
  - then time: active agent time; tool calls and tool time; time per finished ticket.
- **By day**: tokens as stacked bars, by class (fresh input, cache read, cache write, output).
- **Activity heatmap**: tokens per day over 8 weeks; click a day to filter.
- **Token composition** (donut, ≈):
  - starting context by section (Radar's prompt, rules, memory, the harness's system prompt and tool schemas);
  - tool results;
  - the agent's output;
  - cache reads, shown as their own ring segment.

  It answers "is the starting context or the tool output what's expensive".
- **Timing** (donut): model, tool runs by kind, overhead; and for the ticket lifecycle, queued, setup, agent, review, rounds and waiting on you.
- **Rankings**:
  - by workstream and by repo;
  - by role and configuration, each with tokens per finished ticket;
  - by tool and by program;
  - **rules by context tokens**: every rule is paid on every run in its scope, so a long rule in a wide scope shows up here;
  - **slowest steps**: the setup steps and programs that take the most wall time.

**Charting.** shadcn/ui's Chart component, which is Recharts, themed through `--chart-*`. It fits the existing shadcn stack, and the bundle cost is in the web UI, not the `radar` package. The heatmap is a plain CSS grid, because Recharts has none. Read the dataviz skill before building the charts.

## The web UI looks like the docs site

The two already share fonts (Inter, Archivo, JetBrains Mono) and the phosphor green. The web UI looks harsher because `toThemeCss()` collapses several roles into one colour:

- `muted`, `secondary` and the code background are all `code-bg`;
- popovers and cards are both `surface`;
- dark mode's primary is the darker `#21cc76`, not the docs' `#4be592`;
- light mode is pure white with `#0b5e35`, not the docs' `#f6f8f7` and `#0a7a45`.

The change:

- `radar.tokens.json` takes the docs values, light and dark:
  - background, foreground, card, popover, muted, muted-foreground, secondary, accent, border and ring;
  - in dark mode, `#262a2a` borders, the `#f3f6f4` heading colour and the sidebar's own muted tones.
- `toThemeCss()` reads optional tokens for the roles it collapses today: `color.muted-bg`, `color.secondary`, `color.popover`, `color.accent-bg`, `color.sidebar`. A style without them falls back to today's mapping, so custom styles keep working.
- A **chart palette** in the tokens (`color.chart.1` to `color.chart.8`, light and dark) is exposed as `--chart-1…8`. Charts use these, never hard-coded colours, so they follow the person's style. It's checked with the dataviz skill's contrast validator.
- The docs site's own utilities (`plot-label`, `plot-grid`) move into `packages/web/src/index.css`, for the "radar plot" touches on headers and empty states.
- Checked with realistic data in dark and light, at about 1000px and at phone width.

It's about one PR. Nothing else depends on it, because the status colours (`color.status.*`) ship with the work graph.

## Budgets the conductor enforces

From the lead, after a day of PR rounds (2026-12-01). Today a budget is a rule the lead keeps in its head, and that drifts from one session to the next. These rules move into code, using the spend data already recorded (`usage`, per run, with `cost_usd`, and the ledger). In order of leverage, each tied to what went wrong that day.

**7a. Don't spend on noise.** Small, and it would have cut most of the day's waste.
- **Cancelled checks aren't failures.** `checkState()` (`src/forge/github/github.ts`) maps every conclusion other than success, neutral and skipped to `fail`, so a run cancelled or superseded by its workflow's concurrency group queues a round. It becomes `cancelled`, which counts as neither passing nor failing. A round waits until the head's check runs have settled (none queued or in progress) before it's queued. That would have saved three or four rounds on #57, #109 and #84.
- **A round that made no commits is waste.** It's recorded on `pr_round` (`commits: 0`). Two of them in a row on the same PR turn its shepherding off and tell the lead, like a step-back does.
- **Batching.** A queued round already takes in new events until a worker starts it (`pr_round_queued` refreshes). Add a short quiet period (a few minutes since the PR last changed) before a round can start, so a burst of review comments makes one round.

**7b. A spend cap per ticket that triggers a step-back.** Step-backs fire after `ROUND_BUDGET` rounds (`src/prs/stepback.ts`), but cost is the real signal: one wave reached $74 and the action sheets $56 before anything stepped back.
- Each ticket's cap is a multiple (say 3×) of the median cost of finished runs of its kind (coder, PR round, research, step-back), from `usage`. A kind without enough runs yet uses a fixed default.
- Crossing it stops the run, parks the ticket and files a step-back, whatever the round count. It's a new reason alongside "N rounds without converging".
- A ticket filed above its role's default effort gets a higher cap, and its filing needs a reason (`--why`), kept on the ticket.
- An invariant: no ticket's total spend passes its cap without a `pr_stepback` or a park.

**7c. A burn-rate governor per connection.** Today the conductor learns about a limit only by hitting it.
- Track spend against each window a connection has (Claude's 5-hour and weekly windows, a dollar cap) and project to the window's end at the current rate.
- When the projection crosses about 80%: first lower that connection's concurrency, then hold P2 and below, keeping headroom for P0/P1 and for the lead's own session, which draws on the same subscription.
- Out of credits: a 402 already holds the connection (`USAGE_LIMIT`), but the hold re-probes every `HOLD_MS`. It should stay held until a limit check goes through or `radar resume <connection>`.

**7d. Default routes in code, not the lead's judgement.**
- Ship role defaults: Sonnet for CI-fix rounds, verifiers, step-backs and research; Opus at medium for coders.
- Spread work across connections by remaining headroom (from 7c): that day Codex sat unused while Claude ran dry.
- Going above a role's default needs a reason recorded on the ticket (the same `--why` as 7b).

**7e. A waste line in the ledger.** `radar usage --by` and Insights gain a `waste` view: spend by ticket, role and model on runs that bought nothing:
- reaps after a hand-back;
- rounds with no commits;
- rounds on cancelled checks;
- retries after an infrastructure failure (agent down, a lost checkout).

## Later

- **The cost layer**, if wanted. It's a toggle that converts the same token rows, never a separate record:
  - a request's share of its run's reported cost is weighted by price ratio per token class (output about 5× input, cache read 0.1×, cache write 1.25×, or 2× for the hour-long cache), never by raw token counts, so the sum stays exact. The ratios are a small per-family table in the catalog, not a price list;
  - subscription runs show the share of the plan's usage limit used, rather than dollars.
- **Per-stream token budgets**, held or warned like a connection's cap (after 7b and 7c, which do it per ticket and per connection).
- **Fleet health** on the Machines page, like dsh's Fleet Monitor:
  - each machine's CPU, memory and disk;
  - Docker's disk against its budget, broken down;
  - the pool's own size.

  The hub samples itself, and worker machines send the same numbers in their heartbeat. It shows the Docker disk budget's prunes (above) as they happen.
- **Export.** If the person wants Datadog (LLM Observability) or any OpenTelemetry backend, the ledger is the source. Ledger rows map one-to-one onto spans. That's a sink to add later, not a dependency now.

## Considered, not chosen

- **Storing the context itself**, to browse what each request held, as dsh's Context Browser does. Disk is a hard constraint, and the harnesses already keep transcripts. The per-run view reads the transcript on demand instead (Next, item 6).
- **Folding everything from transcripts** instead of the stream. Transcripts live on the machine that ran the agent, and Claude Code prunes them. The stream reaches the hub as the run happens. Transcripts are only for the lead and for backfill.
- **A Docker budget as a percentage.** Docker doesn't report its disk's capacity without running a container, so the budget is in GB.

## Decisions

- **Harness telemetry, built.** The stream and the transcript don't carry every model call: Claude Code's WebSearch makes one of its own that no transcript shows (a quarter of one research run's tokens), and pi's compactions and cache refreshes aren't messages. Each harness's usage now comes from its most complete source, declared on its adapter (`telemetry`, `src/harness/README.md`): Claude Code's and Codex's OpenTelemetry through `radar telemetry-sink`, Radar's pi extension, Grok Build's `usage.json`. Grok Build's OpenTelemetry was left out: per turn like its report, protobuf only, no cost, and it ignores resource attributes.


Recommended in the lead's review; the person approved starting.

1. **Lending reserves**: yes, `lend: true`, off by default, covering reserved workers and checkouts alike.
2. **Retention**: per-request rows for 90 days, then daily totals.
3. **Lanes into streams**: yes, in the first workstreams release, because streams need checkouts from the start.

## Order and size

| Step | What | Size |
|---|---|---|
| 1 | Workstreams: the model (`match` with base branches, `reserve`, `checkouts`, `lend`, `cap`), stream resolution with PR rounds, the validity checks, lanes migrated, the conductor, CLI, briefing, the invariant and replays | 2 PRs |
| 1b | Each stream's page and its live work graph (React Flow and ELK), with the status colours; replaces the Blockers page | 1–2 PRs |
| 2 | The Docker disk budget, on the hub and worker machines | 1 PR, independent; can go first |
| 3a | `run_context`: keep `compile().sections` per run. The cheapest useful piece | small |
| 3b | `requests` and `tool_runs` from the Claude adapter, with tags; `radar usage --by` (in tokens); the invariant after the subagent test | 1–2 PRs |
| 3c | The lead's transcript fold; pi and Codex facts | 1 PR each |
| 4 | After about a week of ledger data: the Insights page and the per-run view, in tokens | 2 PRs |
| 5 | Theme tokens and the chart palette (the docs site's look) | 1 PR, any time |
| 6 | The cost layer; per-stream token budgets; fleet health | later |
| 7a | Budgets: cancelled checks aren't failures, rounds wait for checks to settle, no-commit rounds count as waste, a quiet period before a round | 1 PR, first |
| 7b | Budgets: a spend cap per ticket from median cost by kind, crossing it steps back; a reason to file above default effort | 1 PR, after 7a |
| 7c | Budgets: a burn-rate governor per connection (project each window, lower concurrency, hold P2+, keep the lead's headroom); out of credits stays held | 1–2 PRs |
| 7d | Budgets: role defaults in code, spread by headroom, a reason to escalate | 1 PR, after 7c |
| 7e | Budgets: the waste line in `radar usage` and Insights | small, after 3b (built) |
