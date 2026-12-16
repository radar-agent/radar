# Plan: Radar improving itself (evals)

Status (2026-12-09): steps 1 to 3 of "Order and size" are built, as the evals module (`src/evals/`): the scorecard, the person's controls and A/B experiments on real work. The rest is proposed. Revised so that Radar runs experiments and applies what wins on its own, within limits the person sets, and tells them what it changed and what it gained.

## The problem

A person running Radar chooses, for every role, which configurations it runs on (`harness/connection/model@effort`), and shapes each role (its prompt, tools, skills, budget). Today they choose by feel and by leaderboards. A leaderboard measures someone else's tasks, on someone else's harness, at someone else's prices. The questions a person actually has are local:

- Is the coder on Opus worth it, or does Sonnet do my repos' tickets just as well for a third of the tokens?
- Is the local model good enough for docs tickets on this codebase?
- Did that change to the reviewer's prompt make it better, or just longer?
- With a new model on OpenRouter, where would it fit?

And "best" isn't one thing. One person wants the cheapest configuration that still lands the work; another wants the fastest; a third wants the work right first time and doesn't care what it costs. So Radar should measure several things, show the trade-offs between them honestly, and let the person say what they care about.

The goal is a system that gets better on its own. Radar keeps asking, of every role, skill and configuration: how could this be better, faster or cheaper on the work it actually does? It runs experiments to find out, applies what wins, and tells the person in plain numbers: "I moved docs tickets from Opus to Sonnet in an A/B test: same success, 4.8× cheaper, 2× faster." The person doesn't approve each change. They set the limits (what may be spent on experiments, what quality may never drop below, what's pinned) and Radar works inside them. Eventually a person adds a harness or switches on a model, and Radar finds where it fits, re-orders each role's configurations, tunes the roles' prompts and skills, and creates new roles for kinds of work no role does well.

Concretely, Radar should **benchmark** (how good is each role, on each configuration, at this person's work, at what cost), **experiment** (try a challenger on a share of real work, or on replays of past work), **apply** (change the role, its routes or a skill when the evidence says so), **watch** (undo a change whose results don't hold) and **report** (every change, with its evidence and how to undo it).

## What the field has settled on

The research (sources at the end) agrees on a handful of things, and the design follows them.

1. **Measure many things, not one.** HELM's founding argument: a single accuracy number hides trade-offs, so report accuracy, efficiency and the rest side by side. For agents, Princeton's "AI Agents That Matter" and its Holistic Agent Leaderboard (HAL) go further: an agent evaluated without its cost is meaningless, because calling a model more times buys accuracy. They compare agents on the **Pareto frontier** of accuracy against dollars and tokens, and found simple, cheap baselines often on it while elaborate agents weren't.
2. **Grade with code first.** Anthropic's agent-eval guidance splits graders into code (tests, string checks, static analysis: cheap, objective, brittle), model (an LLM judging against a rubric or comparing two answers: flexible, noisy, needs calibrating) and human (the reference standard, slow). Use code wherever there's a right answer, a model where there isn't, and people to check the graders. Read transcripts, not only scores.
3. **Run each case more than once.** Agents are stochastic. τ-bench's `pass^k` (the chance all k tries succeed) measures reliability, against `pass@k` (at least one succeeds), which measures what's reachable. A worker Radar leaves alone overnight needs `pass^k`, not a lucky `pass@1`.
4. **Error bars, and paired comparisons.** Anthropic's "Adding Error Bars to Evals": report a standard error, cluster it when cases are related, and compare two candidates on the same cases by their per-case differences, which cancels out how hard each case is. With fewer than a few hundred cases, CLT error bars come out too small (Bowyer et al.), so small suites use the bootstrap.
5. **Your own work is the best test set.** A coding agent picked from a leaderboard can flop on a particular codebase. The standard recipe for a repo's own benchmark (SWE-bench's, and tools like RepoAgentBench and SWE-Bench++): take merged PRs, reset the repo to the parent commit, give the agent the task, and grade with the PR's own tests, kept hidden until grading. Watch for PR tests that are stricter than the task (OpenAI's analysis of SWE-bench).
6. **Searching configurations is affordable if you stop early.** Assigning a model to each role in a multi-agent workflow is a known problem: "Which Model for Which Role?" recovers most of the cost/quality frontier at about 10% of the cost of trying every assignment, by spending evaluations where they're most likely to change the answer. MALBO frames the same thing as multi-objective Bayesian optimisation.
7. **Prompts can be tuned against an eval.** DSPy's optimisers, and GEPA in particular: run the system, have a model reflect on the transcripts of failures in plain language, propose a change to the prompt, keep the candidates that are best on at least one case (a Pareto set, not one winner). It beat RL fine-tuning with far fewer runs. The catch every paper repeats: tune on one split, report on another.
8. **Model judges have known biases.** Position (prefers the first answer shown), verbosity (prefers the longer), self-preference (prefers its own family's writing). The standard fixes: show a pair both ways round and average; put length discipline in the rubric; judge with a different family from the one being judged.
9. **Weights come after the frontier.** Combining criteria into one score is compensatory: a great cost can hide a poor success rate. So hard limits filter first ("success at least 80%"), the frontier shows what's not dominated, and weights pick a point on it. Normalising each criterion against the set of candidates (min-max) makes a ranking flip when a candidate is added (rank reversal), so normalise against a fixed reference instead.

Radar doesn't take a dependency for any of this. Inspect (the UK AI Security Institute's framework: datasets, solvers, scorers, sandboxes) and promptfoo are the closest tools, and their vocabulary is borrowed here. But Inspect is Python, and both would sit outside the pool, the policy engine and the ledger, which are exactly the parts an eval of Radar must go through.

## What Radar has today

More than it looks. The evidence an eval needs is mostly recorded already.

- **The usage ledger** (`src/usage/`, `requests`, `tool_runs`, `run_context`, `usage` with `cost_usd`): tokens by class, time, and cost per run, tagged by role, configuration, stream, ticket and machine.
- **The event log**: every run, round, finding by class, step-back, escalation, check failure, review verdict, hand-back outcome and the person's edits.
- **Tickets with acceptance criteria** (`acceptance: {text, done}[]`): a completeness measure for free.
- **Code checks** (`checkChange` in `src/conductor/small.ts`): on the ticket's branch, inside the planned files, near the planned size.
- **The fresh-eyes reviewer** (`review()` in `src/stance/evals.ts`): sees only the brief and the artifact. That's already the model-grader pattern.
- **Two evals**: `radar eval sycophancy` (code-judged, shipped cases in `evals/sycophancy.json`) and `radar eval invariants` (the event log's rules, from the invariants module, `src/invariants/`).
- **The simulator** (`test/sim.ts`) and incident replays, which drive production code with a fake agent and clock.
- **Routing**: `routesFor` + `pickRoute`, with the person's switches (`layerOff`), holds per connection, and spending caps. Every agent start goes through them.
- **The pool**: bounded checkouts, the only place work may happen on disk.

What's missing is the controlled experiment: the same task, run on several candidates, several times, graded the same way, and a way to read the result.

## The design

### Who decides: Radar, inside the person's limits

The same model as a workstream's autonomy (`src/tasks/autonomy.ts`): Radar acts by default, the person sets the ceiling and pins, and nothing a person pinned changes without them.

- **The improvement level**, one setting, `improve` (with `improveMax`, the person's ceiling): 0 `off` (no experiments, nothing changes), 1 `propose` (Radar experiments and puts each winning change in the inbox), 2 `apply` (the default: Radar applies what wins and reports it). A role can have its own level.
- **Pins.** A role's routes, prompt, tools or skills that the person set themselves are pinned: Radar may still measure them, and may tell the person what it found, but never changes them until unpinned. Pinning is one click on the change Radar reported, or `radar role pin`.
- **Limits Radar never crosses**, set by the person with defaults:
  - **The exploration budget**: the share of each connection's spend or usage window experiments may use (default 10%), and a monthly cap in dollars on metered connections. Holds and spending caps per connection apply as to any run.
  - **The quality floor**: a change applies only if it's not worse on success or reliability by more than its error bars, and better on at least one measure the person weighs. Per-role limits ("success ≥ 80%") filter first, as below.
  - **What's switched on**: only configurations the person switched on can be candidates (`layerOff`); a provider that may train on their code never is, unless they allowed it.
  - **Person-only settings stay theirs**: the weights and limits, autonomy ceilings, pins, the person's own roles' permissions (`tools`, `read_only`).
- **Every change is undoable and watched.** Each applied change is an `improvement_applied` event with the experiment behind it. For its first runs after applying, Radar compares production results with the experiment's; if they regress beyond the error bars it reverts on its own and says so. `radar improve revert <id>` undoes one by hand.

Invariants keep this honest, like every unattended process: no change to something pinned, no change applied without its report, no limit set by anyone but the person. The exploration budget is a target the advisors keep to, not an invariant: the run that crosses it is allowed, and going past it is reported.

### Words

- **Case**: one task with a way to grade it. A repo at a commit plus a brief (a code case), or an input plus a brief (a writing or research case), and one or more graders.
- **Suite**: a named set of cases for one role (`coder-myrepo`, `writer-support`). Suites are files, so they can be shared, reviewed and versioned.
- **Candidate**: what's being measured. A role version (prompt, tools, skills, budget) on one configuration. Two candidates differ in exactly one of those in a fair comparison.
- **Trial**: one run of one case on one candidate. A trial is a real run (a claim, a checkout from the pool, a worker), marked as an eval.
- **Eval run**: a suite × candidates × k trials, with a budget, started by the person.
- **Scorecard**: the measures for each candidate, with error bars.

### The measures

Each one is defined in terms Radar already records, so the same measure can be read from production (online) and from an eval run (offline).

| Measure | What it is | Code case | Writing or research case |
|---|---|---|---|
| **Success** (accuracy) | The task was done correctly | Hidden tests pass, and the code checks pass | A model judge's verdict against the rubric, or the person's |
| **Completeness** | How much of what was asked was done | Share of acceptance criteria met | Share of the rubric's required points covered |
| **Quality** | Done well, not only done | Diff size against the reference change, files outside scope, review findings by class | Rubric score (clarity, accuracy of claims, voice) |
| **Reliability** | Success every time, not once | `pass^k` over the trials | `pass^k` |
| **Cost** | What the connection pays | Dollars on metered connections; share of the usage window on subscriptions; zero on your own server, which shows as time | Same |
| **Tokens** | Total, and by class (input, cache, output) | From the ledger | Same |
| **Speed** | Wall time, claim to hand-back | From the ledger | Same |
| **Downstream cost** | Tokens the run caused elsewhere | Review rounds, rescue and finishing runs charged back to it (small-models step 6) | Rewrites |
| **Attention** | The person's time it took | Asks raised, edits to the result | Edits to the draft |

`Cost` and `tokens` are separate on purpose. On a subscription, tokens are what run out; on a metered connection, dollars are. Downstream cost matters because a cheap coder that causes three frontier review rounds isn't cheap. Measuring that was the whole lesson of `docs/plans/small-models.md`.

### Where cases come from

In the order they're worth building:

1. **Tickets Radar landed.** A `done` ticket whose PR merged without the person rewriting it has a brief, a base commit, a final diff and often tests the worker added. `radar eval case add --from-ticket <id>`. Its grader: the tests from the final diff (hidden from the trial), plus the code checks.
2. **Merged PRs in the person's repos.** `radar eval case add --from-pr <url>`: base at the PR's parent, the brief from the PR's title and description (the person can rewrite it, since a PR description isn't a ticket), the PR's own test changes as the hidden grader. Following SWE-bench, a case only counts if the hidden tests fail at the base and pass with the PR applied, so a case that can't be graded is rejected at creation, not discovered later.
3. **Shipped starter suites** in `evals/`: small, for each shipped role (coder on a fixture repo, researcher with known answers, writer with rubrics, reviewer with seeded bugs). They let a new user benchmark before they have history, and they're what a contributor runs before changing a shipped role.
4. **Incidents.** A ticket that went wrong (rounds that didn't converge, a step-back) becomes a case, so the same mistake is checked for next time.

Repo-specific suites stay in `~/.radar/evals/`, never in the repo, because they can contain the person's code and briefs.

### How a trial runs

A trial is a normal run with three differences, and everything else (pool, policy, harness adapters, ledger) is the production path, because that's what's being measured.

- **It never leaves the machine.** An eval ticket has no remote: the policy engine denies `git push`, `gh` and forge writes for it, and it never opens a PR. Its checkout comes from the pool at the case's base commit. The hidden grader files are written into the checkout only after the worker hands back, then the tests run, then the checkout goes back to the pool. Disk stays bounded: an eval run takes pool slots like any work, never more than its share, never creates checkouts outside the pool.
- **It's tagged.** Usage rows and events carry `kind: eval` and the eval run's id, so Insights shows eval spend separately and the online scorecard never counts eval runs as production evidence.
- **It's budgeted up front.** Each run has an estimate (cases × candidates × trials, tokens and dollars from the cases' history or the role's average) and a hard cap, and comes out of the exploration budget. Radar starts runs that fit in it on its own; a run that wouldn't fit asks the person first. Reaching the cap stops new trials and reports what it has. Holds and spending caps per connection apply as always, and only configurations that are switched on can be candidates (`layerOff`).

Eval work runs at the lowest priority, behind real tickets, unless the person says otherwise. An overnight benchmark shouldn't take the workers a real PR needs.

### Experiments on real work

Replays of past work (above) are controlled but cost extra runs. Real work is the larger source of evidence, and it's already graded by what happens to it: the review gate's verdict, rounds to merge, merged without the person rewriting it, acceptance criteria met, tokens, time and downstream cost. So most experiments run on production work.

- **Task types.** "Which model works best" depends on the work. Each run gets a type from what Radar already knows, and results are kept per role × type × configuration, so a role's routes can differ by type (docs tickets on a cheaper model, migrations on the strongest). Built (`taskType`, `src/evals/scorecard.ts`): a module that knows a ticket's kind answers first, through the core's `TASK_KINDS` point (`src/tasks/kinds.ts`; a later module that keeps task kinds on tickets fills it, and the evals module imports nothing of it); else the stage when it isn't the ticket's own work (`pr-round`, `plan`, `stepback`, `stream-plan`, `pr-review`, a module's; with no stage, the stage whose default role the run is); else its labels (`docs`, `tests`, `fix`, `feature`, `refactor`, `research`); else a conventional prefix on its title; else the stage itself, `build` in a repo and `research` outside one. Size isn't read yet.
- **Assignment is random within a type.** For a role and type, a small share of tickets (inside the exploration budget) runs on a challenger instead of the current first route. Random assignment is what makes production evidence fair: the online scorecard's confounding (configurations got different tickets) goes away.
- **Spending experiments where they can change the answer.** Choosing which challenger to try is a bandit problem: Thompson sampling over configurations per role and type, with the reward the person's weighted measures. A challenger that's clearly worse stops getting tickets after a few; one that's close gets more until the difference is settled. A new configuration the person switches on starts with a small share on the types it might suit, so adding a model is enough for Radar to find its place.
- **A run counts for the arm it really ran as.** One rule (`armOf`, `src/evals/arms.ts`) says which arm a run counts for, read from its `workers` row: the configuration it started on (one of the challenger's, or the incumbent's), the version of the role it started as, or the role it ran its stage as. Assignment, the exploration budget and the results all read it. A run the advisor meant for the challenger that started on something else (its connection held, a layer switched off) tested nothing, so it is neither the challenger's evidence nor its spend, and its ticket may still go to the challenger later. The advisor gives a challenger no work while none of its configurations can start (`RouteQuestion.blocked`, the same check the pick makes), so such a run is rare.
- **Configurations someone names.** `radar improve try <role> --models "<configuration> …" [--type <kind>] --why "…"` (the person, the lead or the tuner) tests other configurations, best first, against the one the role tries first now, on all of its work or one type, with no version of the role written. Each must be switched on; the list may not hold the incumbent. It runs like any configuration experiment, takes the role's work over the automatic ones, and a win puts the list first for that type.
- **The budget is a target.** The advisors stop giving challengers work on a connection once experiments have used its share there over the week (and on metered connections, once the month's cap is spent). The run that crosses it is allowed, so going past is expected and isn't a fault: the hourly pass reports a connection where experiments went past by more than their largest run (`exploration_over_budget`, quiet news for the lead, once a week each), and `radar improve` shows each connection's share. A stage experiment's configuration isn't known when its role is chosen, so its budget is measured on all connections together.
- **One-shot stages aren't tested on real work.** The gate's review and verify, and a module's passes, run once as a one-shot: they end with an answer, not a hand-back or failure to judge, the worth of a review (the real problems it finds, the noise it doesn't) shows only later in its findings' outcomes, and their role isn't chosen where a worker starts. Testing them needs a measure of its own (findings verified and fixed against refuted, per review); until then their role is changed in a workflow and compared with `radar usage --by stage` and `radar workflow numbers`.
- **Real work stays safe.** A challenger's work goes through the same review gate and checks as any run, so a weaker model costs rounds, not quality; those rounds are charged to it as downstream cost. Tickets in a stream the person pinned, and tickets they filed with `--no-experiment`, always run on the current route. A ticket that fails on a challenger is retried on the current route without costing it an attempt.
- **Replays for what's risky.** A change to a role's prompt or tools, or a new role, is tested offline on replays first, and goes online only once it beats the current role on the held-out cases.

### Telling the person what improved

Every applied change reaches the person, through the lead and on the page, in plain numbers against what it replaced:

> I moved the coder's docs tickets from claude/subscription/opus@high to claude/subscription/sonnet@medium after an A/B test on 24 tickets: same success (12/12 vs 12/12), 4.8× fewer tokens, 2.1× faster. Undo: radar improve revert imp-7, or pin the coder to keep its routes.

- **News for the lead** (`improvement_applied`, `improvement_reverted`), which it passes on in its own words.
- **An Improvements section** on Home and the Evals page: what changed this week, what it gained in total (tokens, dollars, time saved, success gained), what's being tried now and how much of the budget it's used.
- **A weekly digest**, as quiet news: the running experiments, their standings, and what will likely change next.
- Proposals (level 1, or a change too big for the level) go to the inbox with the same evidence.

### Grading

- **Code graders first**: tests, the code checks, diff statistics. They're the default for code cases and the only grader for success when a test exists.
- **Model graders** for writing, research and review: the fresh-eyes reviewer pattern, a rubric per suite, and three rules from the bias research: the judge is from a different model family from the candidate when one is switched on (and the scorecard says when it couldn't be); pairwise comparisons are run both ways round; the rubric scores length discipline explicitly. A judge's verdict carries its reasons, so the person can read why.
- **The person** as the reference: a sample of judged trials is shown to them in the inbox (agree / disagree), and the judge's agreement rate is on the scorecard. A judge the person disagrees with often is flagged, not trusted.

### Statistics

- Default **k = 3** trials per case per candidate; `pass@1` (mean success) and `pass^3` both reported.
- Error bars from the **bootstrap over cases** (resampling cases, keeping each case's trials together), since suites will be small. With 20 cases the bars will be wide, and the scorecard says so instead of hiding it.
- Comparing two candidates uses **paired per-case differences**. The scorecard says "B is better" only when the difference's interval excludes zero; otherwise "not distinguishable on this suite", with how many more cases would likely settle it.
- A suite under 10 cases gets a warning on every number it produces.

### Choosing: limits, the frontier, then weights

This is the "sliders" part, and the order matters.

1. **Limits filter.** The person sets floors and ceilings that a candidate must meet to be considered at all: "success ≥ 80%", "`pass^3` ≥ 60%", "≤ 400k tokens a ticket", "never a provider that may train on my code" (already a setting, `docs/MODELS.md`). A candidate that misses one is out, however good it is elsewhere. This is where a non-negotiable goes, not into a weight.
2. **The frontier.** Of what's left, the candidates no other beats on every measure. Shown as a scatter (success against cost, by default; the axes can be changed), with the frontier drawn and each point labelled. Often this alone answers the question: the frontier has two points, and the person picks.
3. **Weights pick a point on the frontier.** A slider per measure (0 to 5). Each candidate's measures are expressed **as a ratio to a reference**, the role's current configuration (so the current setup is 1.0 everywhere), and combined as a weighted sum of log-ratios. Ratios to a fixed reference don't flip when a new candidate is added (no rank reversal), log-ratios treat "half the cost" and "twice the cost" symmetrically, and "1.0 = what you have now" is easy to read: a score of +0.3 means better than today by that much, on what you said matters.

   Presets set the sliders for the common cases: **Cheapest that passes** (success floor, then cost), **Fastest**, **Best** (success, completeness, reliability), **Balanced**. A preset is just slider positions, shown as such.

Weights are kept **per role**, because what matters differs: a reviewer's success matters more than its cost; a researcher's speed matters more than its token count. They live in `config.json` as `eval.weights.<role>` and `eval.limits.<role>`, so they're person-only settings, never set by the lead. Until the person sets them, every role uses **Balanced**, and Radar says so in its reports.

### Tuning

Tuning is the loop that turns a scorecard into a change. At level 2 Radar applies it and reports it; at level 1 it proposes it.

**Configurations** (first): for a role, the candidates are its switched-on configurations (the person can narrow them). Trying every one on every case is wasteful, so the run is staged, like successive halving: every candidate on a few cheap cases first; candidates that are clearly dominated (worse on everything by more than their error bars) stop; the rest get more cases. This captures most of what the "which model for which role" research gets from smarter search, with code a person can read. The result is a change to the role's routes, in order and per task type, with the scorecard behind it.

**The role itself** (online part built: `src/evals/versions.ts`, `tuning.ts`, `history.ts`): the candidates are versions of a role, each one change (a `RolePatch`: prompt, description, skills, tools, budget, tier, domains) written whole under `roles/variants/<exp-id>.md`. `radar improve try <role> … --why` puts one on trial (the person, the lead or the tuner; widening only at the drive ceiling), and the advisor starts some of the role's runs as it (`variant` on the advice, the `workers` row and `RADAR_ROLE_VARIANT` for the hook). Arms are compared measure by measure (hand-backs, PR rounds, review findings, step-backs, escalations; tokens, cost, time), and the report says what got better and what got worse. A win is written to the role through the role editor with the change that undoes it, field by field. The tuner (a frontier role the module ships) is filed hourly for a role with 12 judged runs in 30 days, nothing on trial and no tuning in 14 days; it reads the role's worst tickets and its history (`radar improve history`) and proposes one change, with its reasoning (the GEPA approach, online). Still to come: the offline part, where cases are split into a **tuning split** for proposals and a **held-out split** for scoring, so a proposal beats the current role on held-out replays before it goes online.

**New roles and skills** (later still): where a task type does poorly on every role (low success, many rounds), Radar drafts a role for it, from the closest existing role and the transcripts of what went wrong, and tests it the same way. A skill used by a role is tuned like a prompt. A role Radar created is marked as Radar's, so the person can tell it from theirs.

This replaces two roadmap items: "Honing roles from their evidence" (the evidence is the online scorecard; the measurement is the eval) and "Replays that measure memory" (memory on, off and rules-only are three candidates of one role).

**Every change carries its evidence.** An applied change (or a proposal, at level 1) holds the diff to the role or its routes, the scorecard, the frontier, and links to the runs behind it, so a later "why does the coder run on Sonnet?" has an answer: `radar improve why coder`.

### The online scorecard

Before any eval runs, the ledger and event log already say a lot about production. `radar eval scorecard [--role coder] [--since 30d]` folds them per role × configuration: tickets, success proxies (merged without rewrite, acceptance criteria met, rounds to merge, step-backs, escalations), tokens, dollars, time, downstream cost, the person's edits.

It's **confounded**: configurations got different tickets, so the numbers suggest, they don't prove. The scorecard says so in its heading, and its real job is to point at what's worth a controlled eval: "the coder on Sonnet merged 18 of 20 tickets with no rounds at 40% of Opus's tokens; run `radar eval run coder-myrepo --candidates …` to check". It costs nothing to run, so it ships first.

### When to re-run

- A new model shows up in discovery (`src/harness/offers.ts`): the lead tells the person what it might suit. Once the person switches it on, it enters the experiments for those roles and types on its own.
- A role's prompt or skills change (by the person or Radar): the role's suite runs on the current configuration, so a regression shows before a week of production does.
- A contributor changing a shipped role runs its starter suite. That's a check in `pnpm check` only for the code-graded cases on a fake harness (the grader logic); real-model runs stay manual, as all real spend does.

### Surfaces

- **CLI**: `radar eval scorecard`, `radar eval suites`, `radar eval case add --from-ticket|--from-pr`, `radar eval run <suite> --candidates a,b [--trials 3] [--budget 20]`, `radar eval report <run>`, `radar eval tune <role>`. The existing `radar eval sycophancy` becomes one shipped suite under the same runner.
- **Web UI, an Evals page**: suites and their cases; a run's progress and spend live; the scorecard as a table with error bars; the frontier scatter; the sliders and limits, re-ranking as they move (no new runs needed: weights are applied to measurements already taken); a trial's transcript beside its grade.
- **The lead**: knows the scorecard, the running experiments and the latest changes for each role when choosing a configuration (`docs/MODELS.md`, "What the lead knows when choosing"), starts eval runs that fit the exploration budget, and tells the person what changed.
- **CLI for changes**: `radar improve` (what's running, what changed, the budget), `radar improve why <role>`, `radar improve revert <id>`, `radar role pin <role> [--routes|--prompt|--skills]`.

### Data

Suites and cases are files (`evals/<suite>/suite.json` shipped; `~/.radar/evals/<suite>/` the person's), each case a folder with its brief, base, graders and hidden files. Runs are rows in `src/data/tables/`: `eval_runs` (suite, candidates, k, budget, status, spend) and `eval_trials` (run, case, candidate, trial number, the claim's run id, each measure, grader verdicts and reasons). A trial's tokens, time and cost are joined from the ledger by its run id, never copied.

## Order and size

Small first, each step useful on its own.

| # | What | Size |
|---|---|---|
| 1 | Built: `radar eval scorecard` (`src/evals/`, the evals module): the online fold per role × task type × configuration, with the confounding warning. No new runs. Task types from a module's kind (`TASK_KINDS`), the stage, labels, then title prefixes. | 1 PR |
| 2 | Built: the improvement level, pins and the exploration budget (`radar improve level|pin|unpin|budget`, the person's only; kept in the module's own `improve_controls` and `improve_budget` tables rather than config.json until modules have config sections); `experiments` and `improvements` tables; `radar improve`, `accept`, `reject`, `revert`; the route advisor that puts an applied change first; invariants `improve-limits-are-the-persons`, `improve-respects-pins-and-level`, `improve-reported`. The quality floor is applied where changes are found, in step 3. | 1 PR |
| 3 | Built (`src/evals/experiments.ts`): candidates are the switched-on configurations a role already lists; an experiment starts once the first has six judged runs of the type in 30 days; a coin flip then Thompson sampling on hand-back rates choose the challenger's tickets, inside the budget (challengers' share of each connection's tokens over a week; the monthly cap on metered connections); a ticket a challenger ran never gets one again, and `no-experiment` opts a ticket out; decided at six judged runs a side (won: not worse beyond one standard error and a fifth better on tokens, list-price cost or time; lost: worse by two, or no better at 18); the hourly job settles and watches (revert when the applied configuration's first 18 judged runs fall two standard errors below its test); news; `radar improve why`; the budget is a target, with an overrun reported as news rather than an invariant break; a run counts for the arm it really ran as, and a challenger that can't start gets no work; `radar improve try --models` tests configurations someone names. Not yet: the failed challenger run still costs its ticket an attempt; downstream cost (rounds) isn't in the win rule; candidates beyond a role's own list. Originally: Experiments on real work for routes: random assignment within a type, Thompson sampling, early stopping, the fallback to the current route; apply at level 2, propose at 1; the watch after applying and the automatic revert; news, `radar improve`, `why`, `revert`. | 2 to 3 PRs |
| 3b | The retro: a conductor job that reads recent lead and worker sessions (workers keep their sessions, through each harness adapter) and files what it finds as proposals with the evidence attached; friction signals counted per role and configuration on the scorecard (raw database reads or greps of Radar's source, failed `radar` commands, sleep loops, prose replies to news), so a change to a prompt or a command shows whether it cut them. | 2 PRs |
| 4 | Limits, the frontier and weights; presets; per-role settings; routes per task type. | 2 PRs |
| 5 | Replays: cases from landed tickets and merged PRs (validated: fail at base, pass with the change); `eval_runs`, `eval_trials`; the trial path (no remote, pool checkout, hidden graders, `kind: eval`, budget, lowest priority); code graders; `radar eval run` and `report` with `pass@1`, `pass^k`, bootstrap error bars, paired comparison. | 3 PRs |
| 6 | The Improvements section on Home, the Evals page, the weekly digest. | 2 PRs |
| 7 | Model graders with rubrics (writer, researcher, reviewer), pairwise both ways, cross-family judge, the person's agreement sampling; starter suites in `evals/`; sycophancy moved under the runner. | 2 PRs |
| 8 | Role tuning online built: versions of a role as challengers (`radar improve try`), per-measure comparison and reports, the tuner, the per-role record (`radar improve history`, a line on `radar role show` through `ROLE_NOTES`). Still to come: tuning and held-out splits with replay before going online; a skill's own text as a candidate; memory variants. | 2 to 3 PRs |
| 9 | New roles for task types no role does well. | 2 PRs |

Steps 1 to 3 are the first release of this: with them, Radar already finds cheaper or faster routes on real work and tells the person.

**As a module** (`docs/plans/modules.md`): evals lives in `src/evals/` and reaches core only through extension points: `ROUTE_ADVISORS` (`src/harness/routes.ts`, asked by `routeForWork` in `src/harness/pick.ts` where a ticket's run starts: it may pick a challenger among the switched-on routes for a ticket, or put an applied change first), `MODULE_SCHEMA` for its own tables (`src/evals/data/`), `TASK_KINDS` (read, never filled: a ticket's kind from whichever module knows it), `INVARIANT_RULES` for its invariants (`src/evals/rules.ts`), `CONDUCTOR_JOBS` for the hourly settle, watch and tuning, `DEFAULT_DIRS` for the tuner role it ships (`src/evals/defaults/roles/`), `ROLE_NOTES` for its line on `radar role show`, `NEWS`, `GLANCE`, `MODULE_COMMANDS` and `BASH_RULES`. It reads run outcomes from the event log. Home items, routes and pages come with step 5 of the modules plan. Without the module, every role runs on its routes as written and nothing else changes.

## Considered, not chosen

- **One blended score as the headline.** It hides the trade-off the person is choosing. The frontier and the limits come first; the weighted score only orders the frontier.
- **Min-max normalisation across candidates.** Adding a candidate can reverse the ranking of the others. Ratios to the current configuration don't.
- **Asking the person before every change.** The point is a system that improves while they're away. Their control is the level, the limits and pins, the report on every change and one-step undo, the same as autonomy over their workstreams. A person who wants every change put to them sets the level to 1.
- **Experiments only offline.** Replays are controlled but cost extra runs and lag behind the real mix of work. Random assignment on real work, behind the review gate, gives fair evidence at almost no extra cost.
- **A model judge for code with tests.** Where a test can say whether it works, a judge only adds noise and cost.
- **Inspect, promptfoo or another framework as a dependency.** Radar must evaluate itself through its own pool, policy and ledger, and stays dependency-light; their concepts (task, solver, scorer, sandbox) are borrowed.
- **Public leaderboards as the source.** Useful as priors for which candidates to try first, not as the answer.

## Sources

- HELM, Holistic Evaluation of Language Models (Stanford CRFM): <https://arxiv.org/abs/2211.09110>
- AI Agents That Matter (Kapoor, Stroebl, Siegel, Nadgir, Narayanan): <https://arxiv.org/abs/2407.01502>, and the Holistic Agent Leaderboard: <https://agents.cs.princeton.edu/>
- Demystifying evals for AI agents (Anthropic): <https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents>
- Adding Error Bars to Evals (Miller, Anthropic): <https://arxiv.org/abs/2411.00640>, and <https://www.anthropic.com/research/statistical-approach-to-model-evals>
- τ-bench and `pass^k`: <https://arxiv.org/abs/2406.12045>
- SWE-bench's harness: <https://www.swebench.com/SWE-bench/reference/harness/>; SWE Atlas (cost per task against pass rate, `Pass^3`): <https://arxiv.org/abs/2605.08366>
- Separating signal from noise in coding evaluations (OpenAI): <https://www.openai.com/index/separating-signal-from-noise-coding-evaluations>
- Benchmarking coding agents on your own merged PRs: <https://dev.to/donk8r/benchmarking-ai-coding-agents-on-real-pull-requests-22k9>, RepoAgentBench: <https://pypi.org/project/repoagentbench/>
- Which Model for Which Role? Cost-efficient Pareto recommendation for agentic workflows: <https://arxiv.org/abs/2610.26676>; MALBO: <https://arxiv.org/abs/2511.11788>
- GEPA, reflective prompt evolution: <https://arxiv.org/abs/2507.19457>, <https://github.com/gepa-ai/gepa>
- RouteLLM (routing by a cost threshold): <https://arxiv.org/abs/2406.18665>; RouterBench: <https://arxiv.org/abs/2403.12031>
- Inspect (UK AI Security Institute): <https://inspect.aisi.org.uk>
- LLM-as-judge biases: self-preference <https://arxiv.org/abs/2410.21819>; a 2026 survey of mitigations <https://arxiv.org/abs/2604.23178>
- Normalisation and rank reversal in multi-criteria ranking: <https://www.ncbi.nlm.nih.gov/pmc/articles/PMC10272499/>
