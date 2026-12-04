# Plan: benchmarking and tuning (evals)

Status (2026-12-04): proposed, not for the first release. Nothing here is built except what "What Radar has today" lists.

## The problem

A person running Radar chooses, for every role, which configurations it runs on (`harness/connection/model@effort`), and shapes each role (its prompt, tools, skills, budget). Today they choose by feel and by leaderboards. A leaderboard measures someone else's tasks, on someone else's harness, at someone else's prices. The questions a person actually has are local:

- Is the coder on Opus worth it, or does Sonnet do my repos' tickets just as well for a third of the tokens?
- Is the local model good enough for docs tickets on this codebase?
- Did that change to the reviewer's prompt make it better, or just longer?
- With a new model on OpenRouter, where would it fit?

And "best" isn't one thing. One person wants the cheapest configuration that still lands the work; another wants the fastest; a third wants the work right first time and doesn't care what it costs. So Radar should measure several things, show the trade-offs between them honestly, and let the person say what they care about.

The goal: a person can **benchmark** their Radar (how good is each role, on each configuration, at their own work, at what cost) and **tune** it (Radar proposes a change to a role or its configurations, shows the evidence, and the person accepts or doesn't).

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
- **Two evals**: `radar eval sycophancy` (code-judged, shipped cases in `evals/sycophancy.json`) and `radar eval invariants` (the event log's rules).
- **The simulator** (`test/sim.ts`) and incident replays, which drive production code with a fake agent and clock.
- **Routing**: `routesFor` + `pickRoute`, with the person's switches (`layerOff`), holds per connection, and spending caps. Every agent start goes through them.
- **The pool**: bounded checkouts, the only place work may happen on disk.

What's missing is the controlled experiment: the same task, run on several candidates, several times, graded the same way, and a way to read the result.

## The design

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
- **It's budgeted up front.** Before anything starts, `radar eval run` prints the estimate (cases × candidates × trials, tokens and dollars from the cases' history or the role's average) and asks. The run carries a hard cap; reaching it stops new trials and reports what it has. Holds and spending caps per connection apply as always, and only configurations that are switched on can be candidates (`layerOff`).

Eval work runs at the lowest priority, behind real tickets, unless the person says otherwise. An overnight benchmark shouldn't take the workers a real PR needs.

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

Weights are kept **per role**, because what matters differs: a reviewer's success matters more than its cost; a researcher's speed matters more than its token count. They live in `config.json` as `eval.weights.<role>` and `eval.limits.<role>`, so they're person-only settings, never set by the lead.

### Tuning

Tuning is the loop that turns a scorecard into a change. Radar proposes, the person decides.

**Configurations** (first): for a role, the candidates are its switched-on configurations (the person can narrow them). Trying every one on every case is wasteful, so the run is staged, like successive halving: every candidate on a few cheap cases first; candidates that are clearly dominated (worse on everything by more than their error bars) stop; the rest get more cases. This captures most of what the "which model for which role" research gets from smarter search, with code a person can read. The result is a proposed change to the role's routes, in order, with the scorecard behind it.

**The role itself** (later): the candidates are role variants. A frontier model reads the transcripts of failed and low-scoring trials (the GEPA approach) and proposes a change to the prompt, tools, skills or budget, with its reasoning. Each proposal is a candidate. Cases are split: proposals are made from the **tuning split** and scored on the **held-out split**, and only the held-out score is shown. A proposal must beat the current role on the held-out split by more than its error bars, and not break a limit, to be put to the person.

This replaces two roadmap items: "Honing roles from their evidence" (the evidence is the online scorecard; the measurement is the eval) and "Replays that measure memory" (memory on, off and rules-only are three candidates of one role).

**Nothing applies itself.** A tuning result is a proposal in the inbox: the diff to the role or its routes, the scorecard, the frontier, and a link to the trials' transcripts. The person accepts or doesn't. An accepted change records the eval run it came from, so a later "why does the coder run on Sonnet?" has an answer.

### The online scorecard

Before any eval runs, the ledger and event log already say a lot about production. `radar eval scorecard [--role coder] [--since 30d]` folds them per role × configuration: tickets, success proxies (merged without rewrite, acceptance criteria met, rounds to merge, step-backs, escalations), tokens, dollars, time, downstream cost, the person's edits.

It's **confounded**: configurations got different tickets, so the numbers suggest, they don't prove. The scorecard says so in its heading, and its real job is to point at what's worth a controlled eval: "the coder on Sonnet merged 18 of 20 tickets with no rounds at 40% of Opus's tokens; run `radar eval run coder-myrepo --candidates …` to check". It costs nothing to run, so it ships first.

### When to re-run

- A new model shows up in discovery (`src/harness/offers.ts`) or the person switches one on: the lead suggests benchmarking it on the roles it might suit, with an estimate.
- A role's prompt or skills change (by the person or an accepted proposal): the role's suite runs on the current configuration, so a regression shows before a week of production does.
- A contributor changing a shipped role runs its starter suite. That's a check in `pnpm check` only for the code-graded cases on a fake harness (the grader logic); real-model runs stay manual, as all real spend does.

### Surfaces

- **CLI**: `radar eval scorecard`, `radar eval suites`, `radar eval case add --from-ticket|--from-pr`, `radar eval run <suite> --candidates a,b [--trials 3] [--budget 20]`, `radar eval report <run>`, `radar eval tune <role>`. The existing `radar eval sycophancy` becomes one shipped suite under the same runner.
- **Web UI, an Evals page**: suites and their cases; a run's progress and spend live; the scorecard as a table with error bars; the frontier scatter; the sliders and limits, re-ranking as they move (no new runs needed: weights are applied to measurements already taken); a trial's transcript beside its grade.
- **The lead**: knows the scorecard and the latest eval results for each role when choosing a configuration (`docs/MODELS.md`, "What the lead knows when choosing"), suggests runs, never starts one without the person (they cost money).

### Data

Suites and cases are files (`evals/<suite>/suite.json` shipped; `~/.radar/evals/<suite>/` the person's), each case a folder with its brief, base, graders and hidden files. Runs are rows in `src/data/tables/`: `eval_runs` (suite, candidates, k, budget, status, spend) and `eval_trials` (run, case, candidate, trial number, the claim's run id, each measure, grader verdicts and reasons). A trial's tokens, time and cost are joined from the ledger by its run id, never copied.

## Order and size

Small first, each step useful on its own.

| # | What | Size |
|---|---|---|
| 1 | `radar eval scorecard`: the online fold per role × configuration, with the confounding warning. No new runs. | 1 PR |
| 2 | Cases from landed tickets and merged PRs (validated: fail at base, pass with the change); `eval_runs`, `eval_trials`; the trial path (no remote, pool checkout, hidden graders, `kind: eval`, budget estimate and cap, lowest priority); code graders only; `radar eval run` and `report` with `pass@1`, `pass^k`, bootstrap error bars, paired comparison. Configurations only. | 3 PRs |
| 3 | Limits, the frontier and weights; presets; per-role settings; staged search; a routes proposal in the inbox. | 2 PRs |
| 4 | Model graders with rubrics (writer, researcher, reviewer), pairwise both ways, cross-family judge, the person's agreement sampling; starter suites in `evals/`; sycophancy moved under the runner. | 2 PRs |
| 5 | The Evals page. | 2 PRs |
| 6 | Role tuning: reflective proposals from failed trials, tuning and held-out splits, memory variants as candidates. | 2 to 3 PRs |
| 7 | Re-run triggers: new model in discovery, role changed. | 1 PR |

## Considered, not chosen

- **One blended score as the headline.** It hides the trade-off the person is choosing. The frontier and the limits come first; the weighted score only orders the frontier.
- **Min-max normalisation across candidates.** Adding a candidate can reverse the ranking of the others. Ratios to the current configuration don't.
- **Applying the winner automatically.** A tuning result changes what every future run costs and does; it's the person's call, like any change to a role.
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
