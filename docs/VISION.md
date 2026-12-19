# Vision

Describe the kind of work you want Radar to do. Radar builds a workflow for it: a graph of steps, each one done by an AI agent, a script or you, with the decisions between them. Each step is set up the way you like to get things done, so you keep control where you want it and Radar automates the rest.

That's the whole product. Everything else serves it:

- **The workflow is the unit of work.** Building software is one workflow, and Radar ships it. Answering a customer, a weekly review and a release are others. A workflow is a document anyone can read, draw or ask Radar to change, and every version is kept.
- **You choose where you're in the loop.** Each kind of decision has a setting: run it, draft it for your OK, or ask you. Radar can't loosen those settings itself, and every action an agent takes passes a check in plain code first.
- **Steps reach what you connect.** An agent step runs on any harness (Claude Code, pi, Codex, Grok Build), any connection (a subscription, an API key, a model you run) and any machine you add. A tool step reaches any service or MCP server you connect. If there's a tool for it, a workflow can use it.
- **It gets better, and shows you the proof.** Radar measures every step against the workflow's goal. A change to a workflow or a role is tried on real work first, kept only if it does better, and reported with the numbers.
- **It knows your world.** Radar remembers your decisions, rules and how you like things done, each with its evidence, so every step starts from what's true for you. And it records every step, so you can see what it did, what it cost and where your data went.

What's built is in the [README](../README.md) and [Architecture](ARCHITECTURE.md); what's next is in the [Roadmap](ROADMAP.md). This document is the why.

## What Radar is for

1. **Your process, run the same way every time.** You describe the work once, and Radar builds the workflow. Agents take the steps that need judgement, scripts and rules take the rest, and the run stops only where you said it should. Radar's job is rigour: solid execution, and telling you, with evidence, when the path you've picked won't get you there.
2. **Any agent, any model, any machine.** An agent is a harness (Claude Code, pi, Codex, and more to come) on a connection (a subscription, an API key, a model you run) with a model and an effort. Radar runs them on this machine or your others, with the same guardrails on each, and moves work to the next configuration when one hits a limit or a spending cap. You switch on what may be used, at every level.
3. **It learns how you work.** How you like software built, how you write, what you've ruled on, which streams of work you care about this month. It learns from what you actually do (your edits, your overrides, your decisions), not from every passing remark, and nothing it infers becomes a rule until you accept it.
4. **Steps you can tune.** A step's agent runs as a role: a small file with a prompt, its tools and skills, what context it gets, and the configurations it runs on. Radar ships coders, researchers, writers, reviewers and more; you write your own. Every run leaves evidence (review findings, rounds, proposals accepted or declined, your edits), and that evidence is how a role, and the workflow around it, gets better.
5. **A hub you can see.** Every workflow is a graph on the Flow page, every process runs in a named tab, every change is an event, and the web UI shows the work, the inbox, memory, rules, machines, models and what each run cost. Close the tabs and nothing of Radar is running.

## Principles

1. **Code before tokens.** Every step that doesn't need judgment is deterministic code: queueing, leases, git, scheduling, retrieval, budgets, rendering and the guardrails. Models are called for judgment, critique and writing. The conductor is the model for this: plain code, no model in it.
2. **Small stable prefix, everything else just in time.** An agent starts with its role, the rules in scope for this task and the few records that matter, within a token budget, and asks Radar for more when it needs it. A small injected context plus on-demand search beats both "load everything" and "search only".
3. **One set of guardrails, whatever the agent.** Every tool call from every harness goes through the same policy engine before it runs. A harness without a hard veto is shown with a warning wherever it's chosen. Credentials stay with Radar: agents act through it, never with the keys themselves.
4. **Learned behaviour is evidence-gated and visible.** Nothing Radar infers about you becomes a standing rule without repeated evidence and your approval. Curated skills and rules help; self-generated ones, on average, don't.
5. **Disagree once, with evidence; then commit.** Never cave to social pressure. Change position on new evidence only.
6. **Budgets are hard constraints.** Disk, checkouts, spend and usage limits are budgets Radar enforces, not hopes. Checkouts come from a fixed pool per repo and are reused; nothing creates copies of a repo outside it.
7. **Your attention is the scarcest budget.** One model can finish one task; what limits many tasks at once is how many you can follow, three to five by DeepSeek's count. So Radar takes as little of your attention as it can and gives as much as it can: it speaks when you must decide or can use a result, keeps chat short and deliveries complete, and puts what waits on you first and a healthy state nowhere.
8. **Your data is yours.** The app holds code and defaults. Everything you configure, create or teach lives in `RADAR_HOME`. Radar has no telemetry.

## How it fits together

```
┌─────────────────────────────── the hub (this machine) ───────────────────────────────┐
│  KERNEL (TypeScript + SQLite, no model calls)                                         │
│   work graph · conductor · checkout pool · policy engine · context compiler           │
│   review gate · PR follower · usage ledger · vault · web UI                           │
│                                                                                       │
│  MODULES (each can be taken out; they reach the kernel only through extension points) │
│   invariants · services · ingest · evals · tools                                      │
│                                                                                       │
│  RADAR, the lead (you talk with it: in charge, plans, asks you, never does the work)  │
│                                                                                       │
│  ROLES (defaults/roles/*.md, yours in RADAR_HOME/roles/)                               │
│   coder · researcher · writer · reviewer · verifier · step-back · ingester · your own  │
│                                                                                       │
│  HARNESS ADAPTERS ── Claude Code │ pi │ Codex │ …   one interface, one policy engine    │
└───────────────────────────────────────────────────────────────────────────────────────┘
        ▲ work out, branches and events home (HTTP, per-run tokens, fenced by epoch)
┌───────┴─────────── worker machines (radar node) ───────────┐
│  their own checkouts, models and test infrastructure;       │
│  no forge token, no copy of the vault                       │
└─────────────────────────────────────────────────────────────┘

RADAR_HOME (~/.radar, or -p <profile>): config · radar.db (tickets, memory, rules, voices, events, usage) ·
roles/ and prompts/ overrides · skills/ · styles/ · sources/ · pool.noindex/ · logs/
```

**Layering:** app defaults, then `RADAR_HOME` overrides, then a project's `.radar/`, which loads only after you trust that project.

## The work: what matters most

The work graph is the core: tickets with priorities, blockers, parents and workstreams, claimed as leases and handed back for review. On top of it:

- **Radar** (the agent you talk with; its role is called the lead) is in charge of all of it and answers to you: it turns what you say into work, keeps the queue honest, and asks you only for decisions that are yours. It leads every workstream today, so every worker reports to it; later, a team lead may run one stream and report to Radar, which stays responsible for everything. Agents other than Radar file *proposals*; only Radar and you queue work.
- **Workstreams** set workers and checkouts aside for the work you care about most, and lend them out only when the stream has nothing ready.
- **The inbox** is everything waiting on you: asks, reviews, proposals, rules to accept, machines that need a look. Each item says what it's holding up.
- **Rounds and step-backs** keep work from looping: a review blocks only on verified correctness or security problems, and work that isn't converging gets a read-only step back instead of another round.

Where it's going: the lead triaging against a ranked note of what matters this month, standing rulings that take you out of recurring calls, and rules for where capacity goes by default.

## Agents, models and machines

A configuration is `harness/connection/model@effort`, and each role has a list of them, best first. Four layers can each be switched on or off: harness, connection, model and effort. Holds and spending caps belong to a connection. When a configuration can't run (a usage limit, a cap, a machine offline), work falls through to the next. The details are in [Models](MODELS.md).

Machines are where workers run. The hub keeps the database, the conductor, the review gate and the credentials; worker machines dial out, take work, push their branches home and stream their output back. A ticket can ask for labels (a GPU, a test stack) and goes where it fits.

Where it's going: every agent worth running behind one adapter each (and ACP for the rest), every forge behind one interface, usage limits seen before they're hit, and machines you can add from your phone.

## Learning how you work

### Memory

| Record | Holds |
|---|---|
| `source` | a transcript, document, chat session or import, kept on disk and indexed |
| `note` | a thread, person, topic, project or customer: markdown plus beliefs |
| `belief` | a claim with its basis (observed, reported, inferred, confirmed), evidence, what it rests on, and when it was true; invalidated, never deleted |
| `rule` | a way of working, learned or stated |
| `journal` | a decision, experiment or ruling: context, options, choice, why |

One pointer format everywhere (`ticket:rd-x`, `note:slug#b3`, `commit:abc`). When a belief goes stale, everything resting on it is flagged.

### Rules

A ruling is told apart from a passing suggestion structurally, not by prompt wording:

- **Only an explicit ruling enters as accepted.** A small model tags each message as a ruling, an instruction, a suggestion or a question; only rulings can create accepted rules.
- **Everything else starts as a candidate**, promoted to proposed after independent signals agree (you edited diffs the same way in two repos), and accepted only when you approve it.
- **Content from email, the web or other tools never creates rules.** It creates `reported` beliefs at most, as a defence against memory poisoning.
- **Rules surface when they apply**: the context compiler puts the ones in scope into the task's prompt, with ids an agent can cite. Models follow stated preferences poorly after about ten turns unless they're re-surfaced.

**The sleep pass** runs on a cheap model from the conductor's loop. It mines your edits for candidate rules, detects contradictions, cascades staleness, decays unused rules, flags ones you keep overriding, and emits itemised deltas (add, merge, retire, each with evidence) you review, never a rewrite.

**Measure it, don't trust it.** A rule that doesn't move edit distance, override rate or tokens per task gets retired.

### Stance

Models agree too readily, and pushback roughly doubles the rate of caving. So stance is designed in:

- before a non-trivial action, restate the intent in one line; ask one question only when readings differ materially and the action is costly;
- when something looks wrong, give the single strongest concern with evidence (a file and line, a number, a source) and a confidence, once; then commit;
- creative and architectural direction is yours: critique execution and risk, not taste;
- high-stakes output goes to a separate reviewer with fresh context and, where possible, another model family;
- a pushback suite (`radar eval sycophancy`) checks Radar doesn't abandon a correct claim without new evidence.

### Voices and styles

Voices are records: a style card, a few examples, preferences learned from your edits, and consent. Another person's voice defaults to draft-only, with disclosure. Styles are one design-token file (W3C DTCG) that code renders into HTML, slides, PDF and documents; the model writes only content.

## Roles you build and hone

A role is a file in `defaults/roles/`, overridable in `RADAR_HOME`:

- a **prompt**, short;
- its **tools** and **skills** (skills inlined when small, indexed when not);
- what **context** it gets and how many tokens each part may use;
- its **configurations**, best first, and whether it may change files.

Starting context for routine work stays around 5 to 10k tokens, ordered by stability (tools, role, style, rules, task) so the prefix caches.

Every run of a role leaves evidence: the review gate's findings by class, rounds and step-backs, proposals accepted or declined, your edits to what it wrote, and what each configuration cost. Today that evidence becomes rules and scorecards, and A/B tests on real work move a role to a better configuration inside the level, pins and budget you set (`radar improve`, the evals module). Where it's going: roles honed from it, with Radar changing a role (its prompt, its tools, its configurations) from what its runs show, measured against replayed work, within the same limits.

## Where we hold the line

- **Breadth comes from roles, not new systems.** Research, planning, finance or go-to-market are role packs (a role, its skills and a recipe) on the same core. Multi-agent work costs many times the tokens of a single agent, so it's for work that's genuinely parallel.
- **"Learns from me" must not mean "obeys everything I've ever said".** Most of what you say is context; only what you mean as a rule becomes one.
- **Writing as other real people needs consent.** It's the feature most likely to cause real-world harm, so draft-only is the default.
- **Taste-learning is unproven at the scale of months.** Our own replays and numbers are the evidence, not recall benchmarks.
- **A weak model's confidence isn't evidence.** Small and local models are worth running for narrow work; their judgement calls get checked by a stronger one.

## Sources

Harnesses and orchestrators:
- Hermes Agent: github.com/NousResearch/hermes-agent (architecture, memory, skills, delegation).
- pi: github.com/earendil-works/pi (extensions, SDK, RPC).
- Orca: github.com/stablyai/orca.

Memory:
- Letta sleep-time compute (arXiv 2504.13171).
- Zep/Graphiti bitemporal graph (arXiv 2501.13956).
- A-MEM (arXiv 2502.12110).
- ACE (arXiv 2510.04618).
- Dynamic Cheatsheet (arXiv 2504.07952).
- SkillsBench (arXiv 2602.12670).
- Evaluating AGENTS.md (arXiv 2602.11988).
- MINJA memory injection (arXiv 2503.03704).
- PRELUDE/CIPHER learning from edits (arXiv 2404.15269).
- PrefEval (arXiv 2502.09597).
- LongMemEval (arXiv 2410.10813).
- Anthropic: context management and the memory tool; effective context engineering.

Stance:
- Sharma et al., sycophancy in RLHF (arXiv 2310.13548).
- OpenAI, "Expanding on sycophancy" (2025).
- ELEPHANT (arXiv 2505.13995).
- Clarify When Necessary (arXiv 2311.09469).
- Debate collapse (arXiv 2509.23055).

Voice and style:
- Few-shot imitation limits (arXiv 2509.14543, 2509.24930).
- W3C Design Tokens Format 2025.10.

Context:
- agentskills.io.
- Anthropic: advanced tool use; code execution with MCP; prompt caching; multi-agent research system.
- RouteLLM (arXiv 2406.18665).

Several 2026 papers above are preprints, and some benchmark figures are vendor-reported. Treat them as direction, not proof.
