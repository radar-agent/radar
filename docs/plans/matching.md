# Plan: matching work to the configuration that can do it

Status (2026-12-16): decided; step 1 (record), step 2 (learn), step 3 (route, in shadow until the person turns it on) and step 4 (reduce and split, with routing on) built ("What step 1 built" to "What step 4 built", below), steps 5 and 6 to come. The decisions below (the outcome label, the reference set, the routing log, pooling, floors, effort, the rubric) were settled on 2026-12-16. Builds on what's built in `docs/plans/evals.md` (scorecard, experiments), `docs/plans/small-models.md` (plan first, code checks, moving early) and `docs/plans/workflows.md` (flows).

## The problem

Radar will run on many configurations (`harness/connection/model@effort`), and there are many kinds of work: code, review, research, writing, design, and later images, data and embeddings. Today the lead matches them by feel. Each role has a list of configurations, a ticket has a risk and an effort, small models are tagged by hand, and the scorecard buckets results by a task type read from labels. Nearly every run's type comes out `other`.

What's missing is one way to say, for every piece of work before it runs, how hard it is and how big it is, and, for every configuration, how hard and how big it can handle. Both must be on the same scale, so matching is a calculation, not a guess. When nothing Radar may use can do the work, the same numbers should say so, and say what to do about it: decide things first (research, a spec), or split the work, recursively, until every piece fits.

Two things make this hard. **Size and complexity are different.** A long, repetitive sweep is easy for a cheap model, and a three-line change to an ownership rule may need the best model there is. **A model isn't the unit.** The same model scores 10 to 30 points apart under different harnesses, and more effort sometimes makes it worse. pi adds almost nothing to the context, while Claude Code adds a lot. So abilities belong to configurations, learned from Radar's own runs, with public benchmarks only as a starting guess.

## What the field has settled on

Five research passes (sources at the end). Many 2026 results are preprints, several single-author, and the platform claims are vendors' own, so read them as direction, not as settled fact. Where the research is thin, it says so.

1. **Put tasks and models on one scale.** Item response theory (IRT), from psychometrics, is the standard way: P(pass) = σ(a·(θ − b)), where θ is the model's ability, b the task's difficulty, and both are on the same logit scale. Epoch's Capabilities Index fits about 270 models and 40 benchmarks this way. Its rule: keep task difficulties fixed and re-fit only abilities, so the scale doesn't drift. IRT-Router routes queries with it, and "Agent Psychometrics" splits ability into a model part and a scaffold part. METR's time horizon does the same on a time scale: a model's 50% or 80% horizon is the human-expert task length where its success crosses that line. The 80% horizon is 4 to 6 times shorter than the 50% one.
2. **Size and complexity are separate axes.** Wood's task-complexity model has three parts: component (how many acts: size), coordinative (how they interact) and dynamic (how much the target moves). Story points are known to fail because they blend effort, complexity and uncertainty into one number. METR finds that "messier" tasks of the same length are harder, and that horizons differ 40 to 100 times between domains while improving at the same rate. So size, difficulty and kind of work each need their own number.
3. **Difficulty predicted from the text alone hits a ceiling.** From the problem statement only, the best predictors reach an AUC of about 0.72 to 0.79 (0.84 with richer features). Static features of the change (how fragmented it is across files and hunks, how big the repo is) do as well as a model judge. Asked directly, an LLM rates difficulty poorly. Asked to compare two tasks ("which is harder?"), it does better. Microsoft's ADeLe scores 18 rubric dimensions, 0 to 5, and predicts per-task success at about 88% accuracy. A rubric of features beats one gut number.
4. **Routers mostly don't beat simple baselines.** LLMRouterBench (2026) found that many routers, commercial ones included, barely beat trivial ones. Most of the loss comes from never offering the right model, and a curated pool beats a large one. What does work:
   - a cheap verifier and escalation: a cascade, when failures can be detected (tests, CI, an empty diff);
   - priors from benchmarks, updated online from your own outcomes: a bandit, pooled by task type;
   - a tolerance the person states ("within 2% of the best", in Azure's and Bedrock's routers), not models the person picks.
5. **Partial runs predict better than the prompt.** SWE-Router lets a cheap model work a few turns, then predicts from the partial run whether it will succeed (Route-AUC about 0.78, against 0.63 from the prompt alone). Radar's "moved early" rules for small models are this idea done with code.
6. **You can't split complexity away.** ACONIC measures complexity as how tangled a task's dependencies are. Splitting leaves the total unchanged and only lowers each piece's share, and only when the cuts fall where pieces barely depend on each other. Multi-agent setups help work that splits into parallel parts (+81%) and hurt every sequential planning task (−39% to −70%). Returns turn negative once one agent already succeeds about 45% of the time. What lowers complexity is deciding things up front. A strong model's plan doubled a weak model's SWE-bench Lite score (15% to 29%). Aider's architect/editor split matched a far dearer model at a fourteenth of its cost. Repository summaries didn't help: decisions do, background doesn't.
7. **Decompose as needed, and not deep.** ADaPT tries first and splits only when the executor fails, with a maximum depth of 3 or 4. Most of its gain comes from the first level. Fixed plans break on what's found while executing, so later pieces must be revised from what earlier ones learned (TDAG, ReCAP). A check at the parent level cuts error amplification from 17× to 4×. The commonest multi-agent failures are poor specs (about 44%) and missing verification (about 24%).
8. **Public benchmarks are weak priors.** SWE-bench Verified is saturated and contaminated: OpenAI stopped reporting it, and Epoch rates it flawed. Agent PRs that pass its grader are merged by maintainers about 24 points less often than the score suggests. Most leaderboards score an agent and model together, with the vendor's best scaffold. Use them to decide what to try first, with the weight of a few runs, and let Radar's own outcomes win. OpenAI stopped reporting Verified in February 2026 after finding that 59% of the problems it audited had flawed tests or descriptions. SWE-bench Pro's private split scores 5 to 8 points below its public one. Terminal-Bench 2.0's reported scaffolds were each chosen to maximise their model's score.
9. **The model dominates, the harness matters, the pair matters least.** Where models and scaffolds actually cross, the model explains 81 to 91% of ability, the scaffold 5 to 14% and the particular pair 4 to 5% (one preprint). On public leaderboards most models appear in one scaffold, so the two can't be told apart there; Radar can, but only if the same model runs under more than one harness on purpose. Agent success is bimodal (some tasks always solved, some never), which a beta-binomial or hierarchical logistic model handles and a plain average doesn't (UK AISI's HiBayES).
10. **Learning from what you chose needs randomness you logged.** The contextual-bandit literature and its tooling agree: record each decision's probability when it's made (Vowpal Wabbit's `action:cost:probability`), keep it above a minimum, and compare policies offline with self-normalised and doubly robust estimators, clipped and with the effective sample size shown. A deterministic chooser (UCB) can't be evaluated from its own logs. Cost works best as a penalty at selection time, paced against a budget, not folded into the learned reward (ParetoBandit, BaRP).
11. **Merge isn't enough as a label, and task type moves it.** Agent PRs merge less than human ones in the same repos (one study: 83.8% against 91.0%), docs merge 16 points more often than features, and merged agent PRs draw verified follow-up fixes at 1.62 times the odds of human ones. Follow-up fixes can be linked by a model judge about as reliably as by people (κ 0.78 against 0.77). No study measures revert rates directly; follow-up fixes are the nearest measure.
12. **Judges are noisy in known ways.** Code judges do better pairwise than pointwise, with thinking, and with the full output; swapping the order of the two answers changes verdicts, so every comparison runs both ways. A judge no stronger than the worker can at most halve the human labels needed, so the person's own labels stay the calibration.
13. **Platforms plan first and cap a session's size** (vendor claims). Devin's docs put the limit at about three hours of human work per session and say to split longer work; Cursor's large runs use recursive planners, workers that don't see the whole system, and a judge per cycle, after flat coordination stalled at the throughput of two or three agents; Codex, Factory, Jules and Cursor all put an editable or approved plan before code. Pairing a strong planner with a cheap editor is itself worth measuring (Aider: 64% at a fourteenth of the cost).

## The design

### Words

- **Kind** (of work): what ability the work draws on: `code`, `review`, `research`, `writing`, `planning`, later `visual`, `data`, `embedding`. A registry, not a fixed list (below).
- **Difficulty**: how much understanding and judgement the work needs, on Radar's **1–100 scale**.
- **Size**: how much work there is, on its own 1–100 scale, from estimated expert time.
- **Stakes**: what it costs if it's wrong. Taken from risk (`src/tasks/risk.ts`), and deliberately **not** part of difficulty: stakes set how sure Radar must be, not how hard the work is.
- **Needs**: yes-or-no requirements: image input, tool calls, a context window of at least N tokens, private data (`keepsPrivate`), an embedding endpoint. These filter; they aren't scored.
- **Profile** (of a task): its kind, difficulty, size, stakes and needs, plus the facets the difficulty came from.
- **Ability** (of a configuration, per kind): on the difficulty scale, with its uncertainty. **Ceiling**: the difficulty at which it succeeds 80% of the time. **Horizon**: the size at which it succeeds 80% of the time.
- **Fit**: the chance a configuration does a task, from its profile and the configuration's ability and horizon.

### The two scales

Both scales go from 1 to 100, and on both, **10 points is one step**.

**Difficulty** is an IRT logit scale. 10 points is one logit, so a configuration whose ability is 14 points above a task's difficulty succeeds about 80% of the time (σ(1.4) ≈ 0.8). That gives ceiling = ability − 14. Reference tasks, fixed per kind, anchor the scale so it doesn't drift as models improve. Abilities move and the anchors don't, as in Epoch's index. The scale has no hard top: when models pass 100, the anchors still mean what they meant. Code anchors to start:

| Difficulty | Code work that looks like this |
|---|---|
| 10 | The change and the file are named in the brief; a test exists (rename, a config value, a message) |
| 30 | A bug in one function, with a failing test or clear reproduction; the repo has the pattern to copy |
| 50 | A feature inside one subsystem, with one real design choice; tests to write |
| 70 | A change across subsystems: an interface or schema changes, several decisions interact |
| 90 | An open design across the system, a new approach, consequences hard to see from the code |

Each kind ships its own anchors (research: "find a documented fact" at 10, "weigh conflicting sources into a recommendation" at 70). They live with the kind's definition, so a module that adds a kind adds its anchors.

**Size** is 10 × log₂(expert minutes), so 10 points doubles the time: 15 minutes ≈ 39, 1 hour ≈ 59, 4 hours ≈ 79, 16 hours ≈ 99. This is METR's measure, kept separate from difficulty. A large, easy sweep is size 80 and difficulty 15.

**Fit** needs both, and neither makes up for the other:

```
fit = σ((ability_kind − difficulty) / 10) × σ((horizon − size) / 10)
```

A configuration far above a task's difficulty still fails work much longer than its horizon, and a long-horizon configuration still fails work above its ceiling. This replaces "complexity picks the model, size picks the split" with something close to it that can be measured. Difficulty mostly picks the configuration. Size picks the split once it passes the horizon of every configuration that clears the difficulty.

### Scoring a task: features first, then a number

A difficulty is a calibrated sum of rubric facets, never one number someone guessed.

| Facet (0–5) | Asks | Why |
|---|---|---|
| **Coupling** | How many parts interact, and how scattered the change is across files and subsystems | Fragmentation is the strongest single predictor of difficulty found |
| **Openness** | How much is still to decide: a spec, or a goal | The thing a plan or research takes away |
| **Novelty** | Is there a pattern to copy here, or must it be worked out | "Repo already has a pattern" is the cheapest kind of easy |
| **Checkability** | Is there a test or check that says it's done (scored inversely) | Without one, a miss passes silently, so success counts for less |
| **Movement** | Does the target shift while working (external systems, flaky environments, other PRs) | Wood's dynamic complexity; METR's messiness |

Difficulty = α_kind + Σ wᵢ·facetᵢ. The weights start equal, and calibration (below) learns them from outcomes. The facets are kept on the profile, so a better model of them can re-score old work.

**Who scores**:

1. **The lead, when it files.** It's already writing the brief, so the facets, the kind and an expert-time guess cost almost nothing (`radar new … --kind code --facets coupling=3,openness=1 --size 45m`). The brief's own lines count too: a brief with `Files:`, `Lines:` and a test is low-openness by construction.
2. **Code, from the repo**: how many files the brief or plan names and how far apart they are, the repo's size, whether tests exist near those files, whether the paths are high-risk (`HIGH_RISK_PATHS`). These are deterministic, cheap, and as predictive as a model judge.
3. **An assessor pass** (a cheap, read-only role, only when the lead didn't score a ticket or its facets disagree with the repo's features): it reads the code, scores the facets, and places the task against three tickets of the same kind from the reference set ("harder than A, easier than B"), asking each comparison in both orders. Comparing pairs is more reliable than an absolute guess, and the person's own labels on the reference set are what it's calibrated against.
4. **After the work**: the observed size (time to hand-back, files, hunks, lines) and the outcome are recorded on the profile. That's how the size guesses and the facet weights get calibrated.

A plan rescores its ticket. A planner's spec (`Files:`, `Lines:`, a test, out of scope) sets openness near 0 and checkability high. That's how planning lowers difficulty, in numbers rather than in prose.

### A configuration's ability: priors, then Radar's own runs

Ability is kept per configuration and kind, but estimated in layers so each run teaches more than one cell:

```
ability(harness, connection, model, effort, kind)
  = model_kind                 shared by every configuration of the model
  + harness offset             learned across models (pi vs Claude Code vs Codex)
  + harness×model              learned only where data exists, pulled hard toward 0
  + effort curve               per model, learned, not assumed to rise
  (+ connection offset         0 unless evidence says otherwise: a provider serving a quantised model)
```

Every term starts from a prior and moves with evidence. This answers the harness question directly. pi and Claude Code running the same model share `model_kind`, and the difference between them is a number Radar measures, along with each harness's tokens per run, which goes into cost.

**Horizon** has the same layers, fit from outcomes against size.

**Priors** come from public sources, through a registry of prior sources, each a small adapter:

- **Epoch AI**'s benchmark data, a daily zip under CC BY, as the backbone: its capability index as the general prior, and per-kind benchmarks mapped to kinds (Terminal-Bench and SWE-bench to `code`, METR to horizon, GDPval and the writing benchmark to `writing`).
- **Artificial Analysis**, free tier, for an independent index, speed and price.
- **LMArena**'s dataset for writing, vision and web work.
- **Facts, not scores**, from OpenRouter's models API, models.dev and LiteLLM's price map (all three without a key), and Ollama's `/api/show` for local models: context, modalities, tool calls, reasoning, price. These fill **needs**, never ability.

Every source spells model ids differently, so the adapters join on models.dev's `canonical_model_id` and an alias table, and a prior that can't be matched is dropped, never guessed. A prior is worth about **3 to 5 runs**, discounted when it's vendor-reported, scaffold-bound, saturated or older than 6 months. The mapping from a benchmark to Radar's scale is fit on the configurations Radar has run itself. Until it has, priors are wide and say so.

**Outcomes** come from what Radar already records, as the graded label below ("The outcome label"). Each ticket usually runs once, on one configuration, so a single task's difficulty can't be fit freely. What's fit is the scorer's calibration (α, the facet weights) plus the abilities: a hierarchical logistic regression. Expect about 30 to 40 outcomes per configuration and kind before its ability settles. Fewer is shown with its uncertainty, as the evals scorecard already does.

**New models.** A configuration the person switches on starts from its prior. The evals module's experiments then give it a share of work in the difficulty bands where its prior says it might pay: about 20 runs of burn-in, a few new configurations at a time, inside the exploration budget (StageRoute's staged entry, ParetoBandit's forced pulls). The harness × model term is only learnable where a model has run under more than one harness, so experiments deliberately cross them. Adding a model is enough for Radar to find where it fits, as `docs/plans/evals.md` intends.

### The outcome label

Nothing is learned until the label is defined, and hand-back rate alone is a poor one: a configuration can hand back every ticket and still leave a fifth of them undone, while another hands back half at high effort and twice the cost. So the outcome of a ticket's work is graded, and each part is recorded on its own so a later label can be computed from the same history:

| Part | Recorded as | Counts against the work when |
|---|---|---|
| **Done** | the ticket ended `done` (or landed) without escalation (`escalate`, moved to a stronger configuration) | it was cancelled as failed, parked, or escalated |
| **Gate** | the review gate passed on the first try | the gate sent it back |
| **Rounds** | PR rounds to converge, counting only rounds the PR could act on (checks or threads it could fix) | more than one actionable round |
| **Step-backs** | step-backs filed on its PR | any |
| **Held up** | merged, and no revert or follow-up fix touching the same lines within N days (default 14) | a revert or fix-up within N days (follow-up fixes are the measure the research supports; revert rates are unstudied) |

A PR waiting on a human's re-review, or only on the merge queue, isn't failing: those rounds and waits never count (they are "settled", from the PR follower). The label is a number from 0 to 1 built from the parts: 1 less what each part that went wrong takes off (done 0.4, gate 0.2, rounds 0.15, step-backs 0.1, held up 0.15), with a part that doesn't apply taking nothing off; a binary **pass** is grade ≥ 0.8, and it is **versioned**: every stored outcome keeps its parts and the label version it was graded with, so a change to the label re-grades history explicitly instead of silently. Learning (step 2) fits the binary pass; the grade is what the scorecard and reports show.

### The reference set

Public benchmarks stay priors. The scale is anchored on this team's own work: a frozen set of 50 to 100 finished tickets, stratified across kinds and difficulty, each with its brief, the accepted diff and its outcome. It's scored once with the rubric (`radar fit reference freeze`), and re-scored whenever the scorer changes (a new prompt, new facet weights, a new assessor model): `radar fit reference rescore` reports how far each ticket moved, and a mean shift of more than 5 points, or a rank correlation below 0.8, is drift to fix before new scores are trusted. The code anchors above are examples for the lead; the reference set is what the numbers are held to.

### Logging every choice

Today assignment isn't random: each configuration gets the work its role and the lead's habits send it, so outcomes are confounded by who got what (the scorecard already labels its numbers so). From step 1, every routing decision records the candidates it considered, each one's estimated success when there is one, the pick, and the **probability it had of being picked** (1 for a fixed list, the arm's share for an experiment, the policy's probability once fit chooses). With those, off-policy estimates (inverse-propensity and doubly robust) can compare a new policy against the logged one without running it, and the "confounded" label can come off once enough decisions were made with a known probability below 1. A policy that never explores can't be evaluated this way, so the chooser (step 3) samples and keeps a small minimum probability for any configuration that clears the floor. Comparisons use self-normalised and doubly robust estimates with clipped weights, and show the effective sample size.

### Pooling sparse data

About 2,000 finished tickets spread over configurations, kinds and bands leaves most cells with a handful of runs. The hierarchy above (model, then harness, then effort, then the harness × model term) shares strength across cells, and every ability is shown with its uncertainty. Choosing uses the **lower** end where the uncertainty is wide: a configuration clears the floor only if its fit at the 20th percentile does, so thin evidence routes conservatively and a configuration earns cheaper work by succeeding, not by being unknown.

### Choosing: needs, then the floor, then expected cost

For a run, among the role's configurations (`routesFor` → `pickRoute`, so the person's switches, holds and caps stay absolute):

1. **Needs filter.** Drop any configuration that can't take the work at all.
2. **The floor.** Drop any configuration whose fit (its lower end, above) is below the floor for the work's stakes and checkability. The floors are an explicit table the person edits (person-only settings, beside the evals limits), set from the first two weeks of recorded outcomes before routing turns on. This table is the starting point:

   | | Strong check (tests, typed reply) | Weak check (judgement only) |
   |---|---|---|
   | standard risk | 0.6 | 0.75 |
   | full risk | 0.85 | 0.9 |

   A cheap, reliable check makes a miss cheap to catch, so a lower floor is safe there. That's where "try cheap and escalate" beats predicting.
3. **Expected cost.** Of what's left, prefer the cheapest expected run: `cost(c) + (1 − fit) × failure cost`. The failure cost is the wasted run, the run that replaces it and the review rounds a miss causes. These are measured per kind and charged downstream, as in the small-models plan. A cheap configuration with a fit of 0.65 loses to a dearer one with 0.95 when misses are costly, and wins when they're cheap. Cost is applied here, as a penalty at selection, never folded into what's learned, which is quality alone.
4. **Sample, don't argmax.** The pick is drawn (Thompson sampling: one draw from each candidate's ability posterior, then the expected-cost rule), and every configuration that cleared the floor keeps a minimum probability (default 5%), so every decision has a known probability above zero and policies can be compared from the log. The probability of the pick is estimated from the draws and logged.

The chosen configuration and its numbers (every candidate's fit, the floor, expected cost, the runner-up, the probability of the pick) go on the run's routing decision, so `radar fit why <ticket>` can explain any choice and calibration can find it. Moving early (`escalate`) stays the safety net. A wrong profile costs one cheap run, not a bad PR.

The lead's rule holds: a ticket doesn't name a model. The lead writes the profile, and the profile picks among the role's configurations.

### When nothing fits: reduce, split, recurse

When no configuration Radar may use clears the floor, the profile says why, and that decides the next step:

- **Too difficult** (above every ceiling): **reduce**, don't split. Splitting a hard task gives hard pieces.
  - If there are open questions, file **research** tickets.
  - Then file a **plan** (a spec: files, behaviour, acceptance test, out of scope, facts with `file:line`), on the strongest configuration, as a blocker.
  - The ticket is re-scored once they land. If the planner can't write the acceptance test, the work isn't specified yet: research again, don't split.
  - This is the small-models planner generalised: today it triggers on a `small` tag, here on a fit below the floor.
- **Too big** (difficulty fits, size past every horizon): **split** along low coupling into chunks with disjoint files. Chunks run in parallel where their files don't overlap and in order where they do (spec-kit's `[P]`). Each chunk is re-scored. The parent gets an **integration check**: the parent's tests and a fresh-eyes review of the combined diff before the parent is done.
- **Both**: reduce first, then split what the plan describes.

The recursion runs as a flow (the flows module: steps, `all:` joins, typed outputs, budgets and depth limits already exist), with stop rules held by code:

- **Depth at most 3**, default 2. Most of the gain is at the first level.
- **Progress or stop.** A child whose profile isn't below its parent's on the axis that failed (difficulty for a reduce, size for a split) ends the recursion, and the lead or the person gets the question. No splitting in circles.
- **Escalate before going deeper.** A spec'd chunk that fails twice on a cheap configuration moves to a stronger one. It isn't split again.
- **One budget per tree**, from the flow's step budget, with tokens added.
- **Discoveries go up.** A child's hand-back can report what it found (`--outcome found`, typed), and the parent's flow revises the specs of siblings not yet started.
- **Beyond every model**, after reduce and split: the person gets an inbox question with the profile and what was tried. Radar never pretends.

Single agent by default: a task that fits one configuration is never split for the sake of it.

### Extending it

Every list here is a registry, so a module adds to it without core knowing its name:

| Point | What a module adds | Example |
|---|---|---|
| `WORK_KINDS` | A kind: description, difficulty anchors, the facets that matter, what passing means, implied needs | An images module adds `visual`, which needs image output and passes when the person accepts the image |
| `DIFFICULTY_FACETS` | A facet and how code reads it from a repo or a brief | A data module adds "schema reach" |
| `ABILITY_PRIORS` | A prior source: fetch, alias, map to kinds | Epoch, Artificial Analysis, LMArena; a team's own benchmark |
| `MODEL_FACTS` | Needs facts for configurations | OpenRouter, models.dev, LiteLLM, Ollama |

The matching itself is a module (`src/fit/`). It fills a route advisor (choosing among the role's list), `MODULE_SCHEMA` (profiles, abilities, priors), `CONDUCTOR_JOBS` (nightly prior refresh and refit), `NEWS` (no fit for a ticket; a configuration's ceiling moved) and its commands and Models-page section. Take it out and every role runs on its list as written, and the evals module falls back to `taskType`, as now.

### What changes in what's built

- **Route advisors compose.** Fit filters and orders; evals' experiments then pick a challenger among what fit lets through. So advisors are a chain, each given the last one's list (built in step 3).
- **The scorecard buckets by profile.** Evals reads profiles through the data layer when the fit module recorded them (kind, plus a difficulty band of 20 points), and `taskType` otherwise. Experiments become per role × kind × band, which is what "does a cheap model hold at difficulty 20 to 40?" needs.
- **Small is derived.** `isSmall` becomes "ceiling below the kind's median work". The `small` and `frontier` tags stay as the person's override. Plan-first, code checks and moving early keep working, triggered by fit instead of by tag.
- **Effort.** The matcher chooses effort, as a dimension of the configuration, measured like the rest and never assumed to help (one model handed back 88% of its work at medium effort and 48% at high, at twice the cost). Stakes act through the floor, not by forcing effort up. A role may pin effort when it needs to, and a pin wins. Until step 3 turns routing on, a ticket's effort from risk (`riskOf`) applies as today.

### Surfaces

- **On a ticket**: `code · difficulty 42 · size 55 (2h) · fit 0.83 on claude/subscription/sonnet@medium`, with the facets on hover. `radar fit why <ticket>` gives the choice, the floor, the runner-up and what each would have cost.
- **Models page and `radar models brief`**: each configuration's ceiling and horizon per kind, with uncertainty, and where they came from ("prior: Epoch; 34 runs here").
- **The lead's operating prompt**: score every ticket's facets when filing; a no-fit says to reduce or split, and how.
- **News**: a ticket with no fit (and what Radar filed instead); a configuration whose ceiling moved by 10 points or more.

## Order and size

Record first, then learn, then route. Each step is useful alone, and the first two change no routing.

Step 3 depends on three fixes elsewhere, each its own change: holds per model (an exhausted model must not hold its siblings on the same connection, or the escalation ladder loses rungs that work), experiment accounting (a challenger run that fell back to the incumbent's configuration must not count as challenger evidence, or abilities learn from runs that never happened), and task types inferred from stage, role and labels in the scorecard until profiles replace them.

| # | What | Size |
|---|---|---|
| 1 | **Record.** The `fit` module, `WORK_KINDS` with `code`, `research`, `writing`, `review`, `planning` and their anchors, the five facets, `--kind`, `--facets`, `--size` when filing. The lead's prompt scores every ticket. The graded outcome (versioned) and observed size recorded as work ends. Every routing decision logged with candidates and the pick's probability. The reference set. `radar fit report`: outcomes by kind × band, and how well the scores predicted outcomes (AUC, against the 0.72–0.79 ceiling for prediction from the brief alone). | 1–2 PRs |
| 2 | **Abilities.** Priors from Epoch plus needs facts from OpenRouter, models.dev and LiteLLM (alias table, discounting), fit nightly with the hierarchical model. Ceilings and horizons on the Models page and in `radar models brief`. Still advisory: the lead reads them. | 2 PRs |
| 3 | **Route.** Advisors chain. Fit's advisor applies needs, floors (the editable table, set from step 1's first two weeks) and expected cost inside the role's list, first in shadow (logging what it would have picked), then live. `radar fit why`. Evals experiments per kind × band. Invariant: no run below its floor unless nothing cleared it and the run is a probe. | 2 PRs |
| 4 | **Reduce and split.** No fit files research and plan blockers (generalising the small-models planner), or splits by size as a flow with integration checks. Stop rules in code. A replay of a too-big ticket and a too-hard one. | 2–3 PRs |
| 5 | **Better scoring.** Deterministic repo features, the assessor pass with pairwise anchors, facet weights learned from outcomes. | 2 PRs |
| 6 | **More kinds.** `visual`, `data`, `embedding` as modules arrive, each with anchors, needs and a pass rule. | per kind |

After step 1 Radar has the data. After step 3 it uses it. Step 4 is the recursion.

## What step 1 built

The `fit` module (`src/fit/`) records; it changes no routing. Where the code forced a choice the design above leaves open, it's here.

- **Kinds and facets** are the core's points `WORK_KINDS` and `DIFFICULTY_FACETS` (`src/tasks/rubric.ts`), so a module adds one without naming fit. Fit adds `code`, `research`, `writing`, `review`, `planning`, each with five anchors, and the five facets. `radar fit kinds` lists them.
- **Profiles** are fields fit adds to the ticket record through `RESOURCE_FIELDS` (`src/resources/registry.ts`): `kind`, `facets`, `size`, set by `radar new`, `radar patch ticket`, the web API and `radar fit score`, checked before anything is written and stored in `fit_profiles` in the same transaction. Every scoring is a row (who, the scorer's version, the source: `filed`, `rescored`, `plan:<ticket>`, and why), so history is kept and a profile is its newest row. Facets given merge with the last profile's; a facet never given counts as its **usual** (coupling 1, openness 1, novelty 1, checkability 3, movement 0).
- **The scorer** (`rubric-1`): difficulty = α_kind + 80 × Σ demand / (5 × the number of facets), rounded and held to 1–100, where a facet's demand is its score, or 5 minus it for checkability. α is 10 for every kind, so with the five facets each weighs 3.2 and a kind's work runs from 10 (every facet at its easiest) to 90, the ends of its anchors; all usual is 26. Size = 10 × log₂(minutes), held to 1–100.
- **A plan rescores its ticket by itself**: when a plan ticket (`plan`, `ticket:<id>`) is done, the fit job sets the ticket's openness to 0, and its checkability to 4 when the spec has a `Test:` line, once per plan. No prompt change was needed; the lead rescores anything else with `radar fit score`.
- **The outcome label** (`outcome-2`, `src/fit/outcome.ts`) is graded by the fit job every 5 minutes for tickets that ended (done or cancelled) after a worker claimed them, and again while a part is pending. Each part is 1, 0, `pending` or n/a, and the grade is 1 less the weight of each part that failed (no PR: rounds n/a; nothing merged or landed: held up n/a; no repo: step-backs n/a; an n/a part takes nothing off, so the same trouble costs the same with a PR and without one: `outcome-1` shared the weight among the parts that applied, which failed any change without a PR that review sent back once), a pending part counted as held until it's known. Choices: a cancelled ticket counts as not done whatever the reason; escalated means an `escalated` event or label; the gate part is the first verdict that judged the work (pass, blocked, step-back, secret). **Actionable rounds** are `pr_round`s that were handed findings and weren't queued by hand; a settled PR (waiting on a re-review or the merge queue) gets no rounds, so its waits never count, and a round the follower later marks `waiting: "human"` is left out by the same rule (`actionableRound`). **Held up**: no PR titled `Revert "<its title>"` (or naming its number), no bug ticket filed as discovered from it, and no red base build, within 14 days of it ending; "touching the same lines" needs the diff and waits for step 5. **Observed size** is the runs' minutes and count; files, hunks and lines wait for step 5.
- **The routing log** is a core event, `route_chosen`, one per run the conductor starts (on this machine or a worker machine): the role, stage, where the list came from, every candidate in the order tried with an advisor's estimate (`RouteAdvice.estimates`) and why it was passed over, the pick, the advisor that ordered the list, and `p`. `route_advised` stays as it was (the evals module reads it). `p` is 1 for a fixed list or an applied change, and an advisor that draws gives its own (`RouteAdvice.p`): the evals challenger's is the coin's 0.5, times the chance Thompson sampling lets it through once it has 3 judged runs (estimated by drawing). Not yet exact: while an experiment runs, a run the coin kept on the incumbent records 1, where its probability was 1 minus the challenger's share; an advisor that declines can't report one today, so step 3 adds that, and until then an off-policy estimate takes those runs' probability from the experiment's window. The lead's sessions and one-shot roles (`runRole`) aren't logged: they carry no outcome to learn from. The invariant `route-logged` checks every agent run the conductor started has its decision.
- **The reference set** (`fit_reference`) is frozen from profiled tickets with a final outcome, taken in turn from each kind × 20-point band, newest first within one, with the title, brief, accepted change (its PR, else branch@commit) and outcome. `rescore` scores the frozen facets with the current scorer, so it measures the scorer's drift; it exits 1 on drift (a mean shift past 5 or a Spearman rank correlation under 0.8).
- **The lead sees profiles** after each ticket its briefing lists (a core point, `TICKET_NOTES`), and its instructions (the module's `GLANCE` and `OPERATING`) ask it to profile every ticket it files.
- **`radar fit report`**: outcomes by kind × difficulty band and by size band (counts, pass rate, mean grade, pending), and the AUC of difficulty separating final fails from passes, beside the 0.72–0.79 ceiling. `radar fit show <ticket>` gives a ticket's profiles and outcome.
- **The scorecard** is unchanged: evals still buckets by `taskType`. `kindForTicket` (`src/fit/profile.ts`) gives a ticket's kind for measuring, its profile's kind and band (`code 41–60`), ready for the point that lets a module tell the scorecard a ticket's kind; fit registers it there once both are in.

## What step 2 built

The fit module learns each configuration's ability and horizon; it still changes no routing. Where the code forced a choice the design leaves open, or departs from it, it's here.

- **The fit** (`src/fit/learn.ts`, `learn()`): the layered model above for ability, `model_kind + harness + harness×model + model×effort + connection`, with priors N(source mean or 50, sd from the prior's weight or 30) on `model_kind`, and N(0, 8), N(0, 4), N(0, 6), N(0, 3) on the rest. The binary pass (grade ≥ 0.8) is fit with the product `σ((ability − difficulty)/10) × σ((horizon − size)/10)`; a profile with no size leaves out the second factor. **Horizon is per model and harness, not per kind** (`model_horizon + harness_horizon`, N(60, 20) and N(0, 8)): the data per kind and size band is too thin for more. The product is fit by MAP with Fisher scoring (Newton's method with the expected Hessian, which stays positive definite for the product, so the fit isn't fragile and needed no fallback), with step halving; uncertainty is the Laplace approximation from that Hessian at the mode, and a configuration's sd is the variance of its sum of terms from the full inverse (cheap at this size), terms it has no runs for adding their prior variance. A prior worth `w` runs has sd 20/√w (one run near even odds carries 1/400 of precision). Ceiling = ability − 14 and horizon = its midpoint − 14 (both 80% points, so "horizon" in the fit formula is the midpoint); p20 = value − 0.84 sd. About 2,000 outcomes fit in about a tenth of a second, both passes; same data, same numbers.
- **Outcomes it learns from**: every graded outcome with a profile whose first run named a model, its pass so far (a pending held-up part counts as held, as the grade does), so merged work isn't left out for 14 days; the nightly refit corrects a pass that later turns. A configuration is its route text; its model is joined to priors by canonical id.
- **Priors** are a core point, `ABILITY_PRIORS` (`src/harness/priors.ts`): a source fetches and returns priors per canonical model id, kind (`*` for every kind) and axis (ability or horizon), on Radar's scale, with a weight in runs and flags (`vendor`, `scaffold`, `saturated`). The fit module ships **Epoch AI** (`src/fit/sources/epoch.ts`): its zip's Capabilities Index as a prior for every kind (weight 4); Terminal-Bench (scaffold-bound, and vendor-reported when the agent's org is the model's) and SWE-bench Verified (saturated) for `code`, DeepResearch Bench for `research`, GDPval for `writing` (weight 3 each); METR's 50% time horizon for horizon (10 × log₂ minutes, weight 3). A benchmark reaches Radar's scale through the ECI: a least-squares line of ECI on the benchmark's score across the models both name (at least 5), then `ability = 55 + (ECI − 150)`. Each model's best result of any version, effort or agent is the one kept. Artificial Analysis and LMArena aren't built.
- **Discounts and weight**: each flag halves a prior's weight, and so does a result older than 6 months; a model's priors combine by weight, worth at most 5 runs together.
- **Calibration**: the map to Radar's scale is a **single shift** (not per benchmark or per kind, which is for later): fit once without source priors, take the runs-weighted mean gap between fitted abilities and their priors over configurations with 10 or more runs at a kind, once two models have them, and fit again with priors shifted by it. Until then priors count half. This uses Radar's runs twice (once to calibrate, once in the fit); with one shift across every model the effect is small.
- **Facts** are a core point, `MODEL_FACTS`, filled by OpenRouter's models API and models.dev (no key). They're stored for step 3's needs filter, and models.dev's `family` and release date resolve a harness's aliases (`opus`, `sonnet`, `haiku`, `fable`: the family's newest). LiteLLM's price map and Ollama's `/api/show` aren't built.
- **Joining** is by `canonicalModel` (lower case, no provider prefix, no router variant such as `:free`, no effort suffix or dated snapshot, dots as hyphens), plus the alias table. models.dev's `canonical_model_id` goes through the same function. An id no source names gets no prior: dropped, never guessed.
- **Fetching** happens only in the fit job, once a day per source (`fit_sources` keeps when each was tried and read, and why one failed; a failed source keeps its last rows), and with `radar fit priors refresh`. The job reaches the network through a new `fetch` on the conductor's context, which `radar conductor` passes and tests leave out, so the read runs beside the loop and no test fetches. Tests use small synthetic fixtures in the sources' formats (`test/fixtures/fit/`).
- **The refit** runs in the fit job when the last fit is a day old or a source was read since. Each fit is a row (`fit_fits`: when, outcomes, the shift, how long) and its findings rows (`fit_abilities`: per configuration and kind, ability, sd, horizon, sd, runs, its model's runs, the canonical model, the prior used); kept 90 days, the newest two always. Reported: every configuration that ran profiled work and every one in a role's list, at every kind.
- **News**: `fit_ceiling_moved`, one event per fit listing each configuration and kind whose ceiling moved 10 points or more, only for configurations with runs at that kind (one with none moves only with its priors, which isn't learning). Quiet news for the lead.
- **Surfaces**: `radar fit abilities [--kind k] [--refit]` (ceiling and horizon with ± and p20, and "prior: Epoch AI; 34 runs here"), `radar fit priors [--model m]` and `radar fit priors refresh`. No extension point reaches `radar models brief` or the Models page, so the lead is pointed at `radar fit abilities` by an `OPERATING` paragraph and its `GLANCE` line instead; the Models page section waits for a point there.
- **Off-policy readiness** (`src/fit/ips.ts`): `snips()` gives the self-normalised inverse-propensity estimate of a policy's pass rate from each ticket's first logged decision (`route_chosen`, candidates that could run, `p`) and its outcome, with the effective sample size; decisions with no known `p` are left out and counted. `radar fit compare` judges choosing by the newest fit (the candidate rated likeliest to pass) or `--prefer <configuration>`. With fixed lists (`p` = 1) only decisions the policy would have made the same way count, so the sample stays small until step 3 explores.

## What step 3 built

The fit module chooses among a role's configurations; it starts in shadow, so nothing changes until the person turns it on. Where the code forced a choice the design leaves open, or departs from it, it's here.

- **Advisors chain** (`advise`, `src/harness/routes.ts`). Each advisor declares an `order` (lowest first; 100 when left out) and is given the list the one before left, the estimates so far, the chance so far (`p`) and the list as it reached the chain (`listed`), plus `runnable`, whether a configuration can start now (the same check `pickRoute` makes: installed, every layer on, the frontier rule, not held). It may filter, reorder or add; an answer that adds back a configuration an earlier advisor dropped is passed over whole, so an experiment's tag never lands on a run that didn't get its challenger. Fit is 10, evals 50, plugins 90 (a ticket's skills' needs reorder whatever came before). `route_chosen` gains `advisors` (each answer: by, note, whether it changed the list, its `p`, its tag and its `log`), and its `p` is the product of the advisors' draws, as if independent; `by` is the last that acted. `route_advised` is written for each advisor that changed the list, tagged the run or gave a version of its role. Evals' applied improvements reorder a list only when no earlier advisor ordered it, and its experiments are identified by the role's list as written, so fit reordering per ticket doesn't stop and restart them.
- **Needs** come from the kind: `WorkKind.needs` (`tools`, `input`, `context`), read against `MODEL_FACTS` merged across sources. Code, research, review and planning need tool calls; writing needs nothing. A fact no source gives keeps the configuration.
- **Floors** are the fit module's own person-only settings (`fit_settings`, `radar fit floor <standard|full> <strong|weak> <0.5–0.99>`, the table above as defaults), beside `radar fit routing off|shadow|on` (default `shadow`). Both are refused to agents in code and by a `BASH_RULES` entry, as the evals limits are. Stakes are `riskOf`'s risk; the check is strong at checkability 3 or more (a facet never given counts as its usual, 3). A configuration clears at p20: fit with ability and horizon each 0.84 sd below their means.
- **Cost** of a run is its configuration's mean `usage.cost_usd` over the last 90 days (per effort when it names one) once it has 3 runs; else its model's price (`MODEL_FACTS`) times the mean tokens of a ticket run on its harness (cache reads at a tenth); else the median of the other candidates' (0 when none is known, so fit alone decides). **Failure cost** is the mean of everything spent on failed tickets of the kind (final fails graded `outcome-1`, by their profile's kind) once there are 5, else three runs of the dearest candidate, or 1 when no cost is known. Costs are read at most every 10 minutes.
- **Sampling.** 400 Thompson draws from each cleared configuration's ability and horizon posteriors give how often each has the least expected cost; each keeps 5% (`MIN_SHARE`, or an even split when 5% each is more than all of it) and the rest is shared by those counts; the pick is drawn from the shares, and its share is the `p` logged. With none cleared, the likeliest by mean fit runs with `p` 1, marked `noFit`.
- **Effort.** A configuration that leaves its effort open is joined by the effort variants the newest fit has numbers for at the kind (`…@medium`, from runs that recorded one or a role that lists one), each a candidate like any other. A role pins an effort with `effort:` in its file (`Role.effort`): `routeForWork` sets it on every configuration of the list before the chain and again after it, so a pin wins over the matcher, an experiment and the ticket's risk. In shadow and off, effort comes from risk as before.
- **Shadow** returns the list unchanged with the choice in `log` (and estimates), so the pick, `p` and `by` are what they'd be without fit. **On** returns the pick, then the others that cleared by expected cost, then the configurations fit has no ability for (no opinion), then those that can't run now (so `route_chosen` still shows why); the rest are dropped. No profile, no fit yet, routing off, or no ability at the kind for any runnable configuration: no answer.
- **No-fit** is news for the lead from the `route_chosen` event itself (fit's `NEWS` entry on that kind, only when on), quiet, telling it to reduce or split; step 4 files that itself.
- **The invariant** `fit-floor`: a `route_chosen` whose fit log is `on`, not no-fit, whose run's configuration fit judged below its floor, and that no later advisor tagged (an experiment's arm), is a break. Probes need no exemption: a probe is routed like any run.
- **`radar fit why <ticket>`** reads each of the ticket's decisions: every candidate's fit, p20, whether it cleared, its run cost (and where it came from), expected cost and share, the floor and why, the failure cost, the pick, its runner-up (the cleared one with the next lowest expected cost) and `p`, and in shadow what fit would have run, on what the role's list would have (`listed`).
- **`radar fit compare`** adds fit's own logged choices against what ran: the self-normalised estimate of fit's policy (its logged shares) on the decisions it logged, beside the pass rate of what ran, and how many it would have run differently. The minimum share is what makes those decisions count in shadow.
- **Not built in this step**: evals experiments per kind × difficulty band (the scorecard still buckets by `taskType`), deriving `isSmall` from fit, the choice for the lead's sessions and one-shot roles (`runRole`), and a `radar role set --effort` (the pin is set in the role's file).

## What step 4 built

With routing on, work no configuration clears is never sent straight to a worker. Where the code forced a choice the design leaves open, or departs from it, it's here.

- **Not a flow.** The design ran the recursion as a flow; it runs in the fit module instead (`src/fit/reduce.ts`), with tickets and blockers. A flow's steps and parallel branches are fixed when it's saved, so it can't fan out a number of chunks known only when the split lands, or order them by which files they share; the stop rules need fit's own numbers (ceilings, horizons, profiles); and fit must not import flows. The tree is a table of the module's own, `fit_tree` (each node's root, parent, depth, part `root|research|plan|split|chunk|check`, files, state, the failing axis, the profile before, how many reduces, its open question, whether its findings went up).
- **Where it hooks in.** Two core points in `src/conductor/small.ts`: `PREPARE_FIRST`, asked after a run's configuration is chosen and before it starts (what to file and wait on, with why; the conductor starts nothing for that ticket that pass), and `MOVE_UP`, asked by the review gate (work that moves to a stronger configuration after failing twice, beside small-model work). The small-models planner is the same machinery: `filePlan` moved to `src/tasks/plans.ts` and takes a purpose, title, labels and blockers; the `small` tag still triggers it, a fit below the floor now does too. Fit's tree job runs among the `CONDUCTOR_JOBS`, and also for a ticket as it's prepared, so a hand-back is read on the next pass.
- **Why nothing fits** (`whyNoFit`): from each candidate's p20 ceiling and horizon on the fit log. Difficulty when it's above every ceiling; size when some configuration clears its difficulty and the size is past the horizon of each that does; both when both; with neither past (a miss of the floor by the product of the two), the axis with less room on the likeliest.
- **Reduce.** Research first when openness is 3 or more (`OPEN_RESEARCH`): a ticket with no repo, stage research. Then a plan on the strongest configuration (fit orders a plan or split it filed by ability at planning when one has planning runs, else at the kind of the work, with no draw), whose brief asks for `Files:`, the change, `Test:`, `Out of scope:` and facts, or a proposal when it can't name a test. The ticket waits on the plan; when it lands, step 1's plan rescore sets openness 0 (and checkability 4 with a `Test:`) and the next pass routes it again. A plan that names no test, or was refused, is reduced again with research, never split; after `MAX_REDUCES` (2) it stops as `untestable`.
- **Split.** A split ticket (stage plan, on the strongest configuration) is asked for chunks as JSON (`{"chunks": [{title, files, size, test?, change?, facets?, lines?}]}`, read with `readReply`). Each chunk is a child ticket (`parent_of`), with the parent's facets at openness 0 (checkability 4 when it names a test) and its own size, blocked by every earlier chunk whose files overlap (same path, one inside a folder the other names, or a glob), and blocking the parent. When every chunk is done, an **integration check** runs: a stage of the module's own, `integration-check` (read-only, the reviewer role, frontier), whose brief asks for the parent's tests on the combined work and a fresh-eyes read of the combined diff, ending `Result: pass` or `Result: fail`. Pass closes the parent; fail stops it as `check`. A chunk cancelled stops it as `chunk`. Fewer than two chunks, or none readable, is `unsplit`. Both: reduce first; the rescored ticket that's still past every horizon is split.
- **Stop rules** (`decide`, all in code): **depth** (the number of splits above a ticket, at most the person's limit, 1 to 3, default 2; a reduce adds no depth); **progress** (a plan that didn't lower difficulty, a chunk no smaller than the whole); **budget**, one per tree (tickets filed, default 12; tokens spent by every ticket in it, default 20 million); **escalated** (work already moved up after failing twice, with nothing stronger clearing it: the route advisor judges only configurations with more ability than the one it moved from); **beyond** (still above every ceiling after research and a plan); **untestable**, **unsplit**, **chunk**, **check**. Depth, budget and progress ask the lead; the rest ask the person. The limits are the person's (`radar fit limits`, refused to agents in code and by `BASH_RULES`).
- **A stop** files an inbox question (`createAsk`) with the profile, facets and what was tried, and two choices: run it as it is on the likeliest, or cancel it. The ticket waits in the backlog, and what the tree filed that hasn't started goes there too, so it spends nothing more. Running it as it is (`radar fit run <ticket> --why`, or the first choice) is the person's or the lead's only, records `fit_run_anyway` and cancels what was filed for it; cancelling cancels those too. Fit polls the question's status in its job: the inbox's answer handling is the core's and knows no modules.
- **Escalate before going deeper.** A chunk is `MOVE_UP` work: failing the code checks or being blocked in review twice on one configuration escalates it (the small-models `escalated` event), and fit's advisor then judges only stronger configurations. It's never split again: an escalated ticket that still doesn't fit stops.
- **Discoveries go up** through `Found:` lines in a chunk's hand-back, not a typed `--outcome found` (hand-back outcomes are the core's): the job adds them to the parent's notes and appends them to the briefs of siblings not yet claimed. A sibling already running isn't re-briefed; the lead hears it (quiet news) and re-briefs if it matters.
- **Shadow** logs `fit_would` once per ticket (what it would do: reduce, split or stop, and why), quiet news, and runs the work as listed.
- **The invariant** `fit-no-fit-held`: a `route_chosen` whose fit log is `on` and no-fit, with no `fit_run_anyway` on its ticket at or before it, is a break.
- **News**: `fit_reduced`, `fit_split`, `fit_chunks`, `fit_checked`, `fit_found` and `fit_would` quiet; `fit_stopped` not. `route_chosen` with no-fit now reads as run as it is by choice.
- **Not built in this step**: risk carried from parent to chunks (each chunk's risk is its own), a chunk's commits integrated onto the parent's branch (each chunk lands as its own work; the check reads them together), and re-briefing a running sibling with a discovery.

## Considered, not chosen

- **One number for everything.** It hides which axis failed, and the remedy differs: reduce for difficulty, split for size, a stronger floor for stakes. A single number can't say which to do.
- **Stakes inside difficulty.** A risky one-line change isn't harder; it needs more certainty. Folding it in would send easy, risky work to expensive models for the wrong reason and teach the calibration nonsense.
- **A deterministic bandit (UCB) as the chooser.** It explores, but its choices can't be evaluated from its own logs, and Radar needs to compare policies without running each.
- **A learned router over embeddings** (RouteLLM, RouterDC, EmbedLLM). They need retraining when the model list changes, the evidence says they barely beat baselines, and they can't explain a choice. IRT with priors adds a model without retraining and explains itself.
- **Public benchmarks as the answer.** They're contaminated, saturated, scaffold-bound and not your repo. They're priors worth a few runs.
- **A model per ticket.** The lead writes the profile, not the model. The role's list stays the person's and the lead's control.
- **Splitting until pieces are small.** Coordination costs 58% to 515%, sequential work gets worse when split, and depth past one level adds little.
- **A fixed taxonomy of work.** Kinds and facets are registries; the five facets and the first kinds are a start, not a schema.

## Decided (2026-12-16)

- **Floors.** Step 1 records only. The floors are set from its first two weeks of data; the table above is the starting point for step 3, kept as a table the person edits.
- **Effort.** The matcher chooses it (above). A role may pin it.
- **The rubric.** 0 to 5 on the five facets is enough. It gets finer only when the learned weights show a facet doing no work, or outcomes show a gap the facets miss.
- **Who decides what.** The lead and planners score (kind, facets, size); the matcher's output is the configuration. A ticket never names a model.

## Still open

- **Partial-run prediction** (SWE-Router): a cheap first few turns read by a model to decide whether to continue. Moving early already does the code version. A model reading the partial run is later, if the numbers say rules miss too much.
- **"Deployed"** as part of the outcome: no deploy signal exists yet; "held up" uses merges, reverts and follow-up fixes until one does.

## Sources

Many 2026 papers are preprints; figures marked † come from secondary summaries.

- METR, measuring time horizons: <https://arxiv.org/abs/2503.14499>; domains: <https://metr.org/blog/2025-07-14-how-does-time-horizon-vary-across-domains>; Time Horizon 1.1: <https://metr.org/blog/2026-1-29-time-horizon-1-1>
- Epoch Capabilities Index (IRT across benchmarks): <https://epoch.ai/data/eci-documentation/methodology>; data: <https://epoch.ai/benchmarks/use-this-data>; what SWE-bench Verified measures: <https://epoch.ai/blog/what-skills-does-swe-bench-verified-evaluate>
- tinyBenchmarks: <https://arxiv.org/abs/2402.14992>; IRT-Router: <https://arxiv.org/abs/2506.01048>; Agent Psychometrics (task features, model and scaffold ability): <https://arxiv.org/abs/2604.00594>
- ADeLe (rubric demand scales): <https://arxiv.org/abs/2503.06378>; difficulty from static features†: <https://arxiv.org/abs/2608.18280>; LLM difficulty self-estimates: <https://arxiv.org/abs/2510.18147>
- Wood, task complexity (1986); Brooks, "No Silver Bullet": <https://www.cs.unc.edu/techreports/86-020.pdf>
- SWE-bench Pro: <https://arxiv.org/abs/2509.16941>; SWE-Lancer: <https://openai.com/index/swe-lancer/>; Terminal-Bench 2.0†: <https://arxiv.org/abs/2601.11868>; GDPval: <https://arxiv.org/abs/2510.04374>; Anthropic Economic Index (Jan 2026): <https://www.anthropic.com/research/anthropic-economic-index-january-2026-report>
- RouteLLM: <https://arxiv.org/abs/2406.18665>; RouterBench: <https://arxiv.org/abs/2403.12031>; FrugalGPT: <https://arxiv.org/abs/2305.05176>; Hybrid LLM: <https://arxiv.org/abs/2404.14618>; MixLLM: <https://arxiv.org/abs/2502.18482>; Arch-Router: <https://arxiv.org/abs/2506.16655>; UniRoute: <https://arxiv.org/abs/2502.08773>; LLMRouterBench: <https://arxiv.org/abs/2601.07206>; StageRoute: <https://arxiv.org/abs/2506.17254>; SWE-Router†: <https://arxiv.org/abs/2607.00053>
- Commercial routers: OpenRouter's: <https://openrouter.ai/docs/guides/routing/routers/auto-router>; Azure's: <https://learn.microsoft.com/azure/foundry/openai/concepts/model-router-how-it-works>; Bedrock's: <https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-routing.html>
- HAL, scaffolds and effort: <https://arxiv.org/abs/2510.11977>; bash-only SWE-bench: <https://www.swebench.com/bash-only.html>; effort as a routing axis: <https://arxiv.org/abs/2509.25426>
- ADaPT: <https://arxiv.org/abs/2311.05772>; TDAG: <https://arxiv.org/abs/2402.10178>; ReCAP: <https://arxiv.org/abs/2510.23822>; ACONIC: <https://arxiv.org/abs/2510.07772>; strong plans for weak models: <https://arxiv.org/abs/2505.20182>; Aider architect/editor: <https://aider.chat/2024/09/26/architect.html>, <https://aider.chat/2025/01/24/r1-sonnet.html>
- Scaling agent systems (where multi-agent helps and hurts): <https://arxiv.org/abs/2512.08296>; MAST, why multi-agent systems fail: <https://arxiv.org/abs/2503.13657>; Anthropic's multi-agent research system: <https://www.anthropic.com/engineering/multi-agent-research-system>; Cognition: <https://cognition.ai/blog/dont-build-multi-agents>; spec-driven tools: <https://martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html>
- Bandits and logs: ParetoBandit <https://arxiv.org/abs/2604.00136>; BaRP <https://arxiv.org/abs/2510.07429>; dueling-feedback routing <https://arxiv.org/abs/2510.00841>; the contextual bandit bake-off <https://arxiv.org/abs/1802.04064>; Vowpal Wabbit's logged format <https://vowpalwabbit.org/docs/vowpal_wabbit/python/latest/tutorials/python_Contextual_bandits_and_Vowpal_Wabbit.html>; doubly robust <https://arxiv.org/abs/1103.4601>; self-normalised IPS <https://papers.nips.cc/paper/5748-the-self-normalized-estimator-for-counterfactual-learning>; Open Bandit Pipeline <https://arxiv.org/abs/2008.07146>; hierarchical Bayesian bandits <https://arxiv.org/abs/2111.06929>
- Pooling and joint estimates: HiBayES <https://arxiv.org/abs/2505.05602>; model or scaffold (cross-classified IRT) <https://arxiv.org/abs/2611.41619>; LMArena's Bradley–Terry method <https://arxiv.org/abs/2403.04132>
- Judges: CodeJudgeBench <https://arxiv.org/abs/2507.10535>; bias in SE judges <https://arxiv.org/abs/2604.16790>; trust or escalate <https://arxiv.org/abs/2407.18370>; limits to scalable evaluation <https://arxiv.org/abs/2410.13341>; noisy-judge corrections <https://arxiv.org/abs/2601.05420>
- Benchmarks: SWE-bench Verified's time buckets <https://epoch.ai/publications/what-skills-does-swe-bench-verified-evaluate>; why OpenAI stopped reporting Verified <https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/>; SWE-bench Pro leaderboard <https://labs.scale.com/leaderboard/swe_bench_pro_public>
- Agent PRs in the wild: AIDev <https://arxiv.org/abs/2507.15003>; by task type <https://arxiv.org/abs/2602.08915>; Claude Code PRs <https://arxiv.org/abs/2509.14745>; failed agent PRs <https://arxiv.org/abs/2601.15195>; follow-up fixes <https://arxiv.org/abs/2609.26847>; review signals <https://arxiv.org/abs/2602.19441>
- How platforms split work (vendor): Devin <https://docs.devin.ai/essential-guidelines/when-to-use-devin>; Cursor <https://cursor.com/blog/scaling-agents>; Codex <https://openai.com/index/harness-engineering/>; Claude Code subagents <https://code.claude.com/docs/en/sub-agents>; Factory <https://docs.factory.ai/cli/user-guides/specification-mode>; Jules <https://jules.google/docs/review-plan/>; Amp <https://ampcode.com/news/model-evaluation>
- Metadata: OpenRouter models API <https://openrouter.ai/api/v1/models>; models.dev <https://models.dev/api.json>; LiteLLM <https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json>; LMArena dataset <https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset>; Artificial Analysis <https://artificialanalysis.ai/data-api/docs>
