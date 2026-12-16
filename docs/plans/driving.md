# Plan: driving work forward (autonomy, goals, and news about what isn't happening)

Status (2026-12-03): the first release is built: the replay (`test/incidents/stream-starved.ts`), cancelled checks, starved and dead-chain news (`src/tasks/drive.ts`), holds, goals and milestones, autonomy levels 0 to 2 with the ceiling and pins (`src/tasks/autonomy.ts`), backlog needing a reason, and the four invariants. Level 3 (`plan`) and plan passes are built too (2026-12-08, `src/tasks/planpass.ts`, replay `test/incidents/lead-tab-draft-starves.ts`), and 3 is the default: the person chose to have them act from the start, not record-only, so record-only isn't built. Level 4, budgets, the proposals threshold, the P0 cap and the spend-ratio news are next (see Later).

**Why level 3 came first (2026-12-07).** At level 2 every starved stream waits on the lead's session, and anything that holds that one tab stops planning everywhere: the person's unsent text in its input box (the waker rightly never types over it) left three streams starved with planned work for three and a half hours. A plan pass runs as its own ticket on the stream's workers, so planning no longer depends on the lead being reachable. What a plan pass may do: queue the stream's backlog tickets, accept proposals, and file new tickets toward the stream's goal, 1 to 6 items, checked in code at hand-back (a bad batch is refused while the planner can still fix it). It needs something to plan from (backlog, proposals, a goal or a milestone); a stream with none goes to the lead. A pass that finds nothing isn't repeated until the stream's state changes, and the lead hears once.

## The problem

Radar is only worth more than the harnesses it runs if it keeps work moving on every front without the person pushing it. Today it stalls, and it stalls silently:

- **Everything that wakes the lead is reactive.** The lead's news (`leadEvents` in `src/lead/wake.ts`) is made of events: a worker asked, released, handed back, finished, proposed. Nothing reports what *isn't* happening. A stream with free workers and nothing ready creates no event, so nothing wakes anyone, and an empty queue stays empty.
- **Streams have capacity but no intent.** A workstream (`src/tasks/streams.ts`) has workers, checkouts, lending and a cap, but no goal, milestone or "done when". Refilling a stream can only follow backlog order and priority, and priority stops deciding anything once there are dozens of P0s.
- **Holds are invisible.** On 2026-12-03 all nine todo tickets were blocked by one ticket used as a gate, parked in backlog for three days. Nothing flagged a chain whose blocker wasn't moving.
- **Planned and proposed work share the backlog.** The lead parked planned chains in backlog (where nothing starts) next to worker proposals and migrated records. Planned work in todo with blockers runs on its own; the lead said it would follow that convention, but a convention lives in a prompt, and prompts drift. Code should hold it.
- **Babysitting outspent building.** Over one day, PR rounds used 184M tokens in 152 runs against 156M in 63 coding runs, partly on checks GitHub cancelled that Radar read as failed.

The goal: Radar takes initiative and keeps driving, without spending tokens waking the lead for nothing. The amount of initiative is a setting, the **autonomy** of each stream: the person sets how far it may go, and the lead sets it for the task within that.

## Autonomy: one slider per stream, with the person's ceiling

Each stream (General included) has an autonomy level, 0 to 4. Each level adds what Radar may do without asking, and what it spends:

| Level | Name | Who starts work | Who plans the next batch | Lead tokens when idle |
|---|---|---|---|---|
| 0 | `off` | Only the person queues tickets. The lead may file proposals. | The person | None, and no starved news: a line on the stream's page |
| 1 | `ask` | The lead plans, and each batch waits in the person's inbox for a yes. | The lead, approved by the person | None: starvation news goes to the person's inbox, not the lead |
| 2 | `queue` | The lead queues its own planned work in todo, with blockers (today's behaviour). | The lead, when news wakes it | A wake when the stream starves or a chain dies (rate-limited) |
| 3 | `plan` | As 2. When the stream starves and its milestone isn't met, the conductor files a **plan pass** (below), whose batch goes into todo with its blockers, within the stream's budget. | A plan pass on its own route, digested to the lead and the person | A digest; the lead is woken for a dead chain or a plan pass that fails, never to fill a queue |
| 4 | `drive` | As 3, and when the milestone's `done_when` is met, the next plan pass proposes the next milestone toward the goal and carries on. | Plan passes, milestone to milestone | A digest; the lead is woken when the goal looks met or a plan pass can't name the next milestone |

What each level allows is enforced by code (the conductor and `canQueue`), not by the lead's prompt.

**Who sets it:**

- **The person sets the ceiling**: `autonomy_max`, globally (config) and per stream. It's person-only: `PERSON_ONLY_CMD` in `src/policy/policy.ts` and `personOnly` in the settings catalog, so no agent, and no prompt-injected brief, can raise it.
- **The lead sets the level** for the task, at or below the ceiling, with a reason: `radar stream set ui --autonomy plan --why "the person asked to finish the UI waves this week"`. It's recorded (`autonomy_set`), shown in the briefing, the digest and the stream's page, and the person can undo it.
- **A level the person set is a pin.** If the person sets a stream's level themselves, the lead may lower it but not raise it until the person unpins it. That's "unless it's overridden by a user restriction".
- **A budget can lower it.** Each stream may have a token budget per day or week, from the usage ledger, whose rows already carry their stream (`usageTags`). When the budget is spent, the stream drops to `ask` until the window resets, and the lead and person hear once.
- **Defaults.** Level 2 (`queue`, today's behaviour) with a ceiling of 3. The person raises the ceiling to 4 when they want a stream to plan for itself.
- **Record-only before Radar acts on its own.** Levels 3 and 4 start work nobody asked for, so a stream begins each of them in **record-only**: its plan passes run, and each batch is recorded (`would_queue`: the tickets it would file, their blockers and why) and shown on the stream's page and in the digest, but nothing is filed or queued. The person turns it off for that stream once what it would have done looks right (`radar stream set ui --record-only off`, person-only like the ceiling); raising the stream to a higher level turns it back on for that level. It costs a plan pass's tokens and none of the work's, and it's how the person learns what a level will do before it does it. After DeepSeek's super-agent prototype, where work nobody asked for needs a rule the team wrote "and starts in a mode that only records what the agent would have done".

## Goals, milestones and holds: what a stream is for

A stream gets three fields: `goal` (what it's for, one line), `milestone` (the next checkable step) and `done_when` (how anyone can tell the milestone is met). The lead's briefing shows each stream as goal → milestone → ready, running and blocked counts → free capacity. Refilling then follows the milestone, not the top of the backlog. Below level 4, a milestone met moves to the next one by the lead's judgement; changing the goal is always the person's.

A stream's short horizon is its todo tickets, chained with blockers where order matters: a planned chain in todo already runs itself, so there's no separate "next up" list. Whoever plans (the lead or a plan pass) fills todo.

**Holds become a state**, not a gate ticket: `radar stream hold ui --why "…" [--until 2026-12-10]` and `radar stream resume ui`. A held stream starts nothing. It shows as held, with why and since when, in the briefing, `radar now` and the UI, and the lead hears once if a hold has lasted past its `--until` or a week.

## News about what isn't happening (code, no model)

The conductor already knows what each stream has ready and running. It adds two kinds of news, both plain code:

- **Starved**: a stream has nothing of its own ready or running for 10 minutes, isn't held, and has a reason to be working: reserved workers, or a milestone that isn't met. An on-demand stream (`radar stream set reviews --on-demand`) has none: it runs work as it arrives, such as review requests, and has nothing of its own to plan, so it's never starved; holding it to quiet the news would stop that work too. Whatever its workers are doing doesn't count. A stream that lends hands its idle reserve to General (`StreamRoom` in `src/tasks/streams.ts`), so on a busy day General's PR rounds fill those workers, the machine never has a free one, and a test of "a free worker and nothing ready" would never fire: the busy-day version of the same stall. General, which has no reserve or milestone, is starved when it has nothing ready and this machine has a worker idle. The news says what the stream has to work with: "stream ui: nothing ready or running for 10 min (its reserved worker is lent to General); backlog has 4 planned tickets and 0 proposals; milestone: wave 4 merged".
- **Dead chain**: todo tickets are blocked by a ticket that isn't moving (in backlog, cancelled, or waiting on the person for longer than a day). "9 todo tickets are blocked by rd-x1y2z3, which has been in backlog for 3 days."

Where it goes depends on the level: level 0 nowhere (off means the person queues the work, so it's only a line on the stream's page); level 1 to the person's inbox, where it asks the yes or no on the next batch; level 2 to the lead; level 3 and 4 to a plan pass, and to the lead only if the plan pass fails or a chain is dead.

## Spending tokens only where judgement is needed

Waking the lead is the expensive part: its session is long. So:

- **Code does everything that needs no judgement, for no tokens**: starting ready tickets, unblocking chains, spotting starved streams and dead chains, enforcing levels, holds and budgets.
- **The lead is woken only for a decision**: a plan for a starved stream at level 2, a plan pass that failed at level 3 or 4, a dead chain, a hold past its date, proposals past a threshold (below), a milestone crossed, a budget spent.
- **Wakes are rate-limited and merged**: one wake carries every stream's news, each stream's starved news repeats only after its state changes, and at most once per 30 minutes per stream. The existing `LeadWaker` only types into an idle tab.
- **Planning happens in a fresh, short context**, not the lead's long one. A **plan pass** is a read-only `planner`-style ticket ("Plan next: ui", on the planner role's routes, so a mid-priced model can do it) that reads the stream's goal, milestone, done tickets and backlog, and returns a batch of 3 to 6 tickets with blockers. It's the small-model planner pattern (`src/conductor/small.ts`), lifted to whole streams. It prefers work that can run side by side: a ten-ticket serial chain keeps one worker busy while two wait.
- **Spend that shouldn't happen is news**: when a day's PR rounds cost more than its building, the lead hears it, with the PRs that cost most.

## Planned versus proposed, held by code

- A ticket the lead files goes to todo by default. Backlog needs a reason: `radar new … --backlog --why "waiting on the API decision"`.
- A lead-filed ticket in backlog with no blocker and no reason, older than a day, is news ("parked planned work").
- Worker proposals keep the `proposed` label and their own triage queue (the inbox's proposals list). When untriaged proposals pass 20, or one is older than a week, the lead hears once.
- Priority means something again: at most a few P0s per stream (more is refused with a reason), and migrated records are archived out of the backlog by a one-off pass.

## The command line

Everything is settable through the CLI, so the lead can do what a task needs, and the person can restrict it:

```sh
radar stream set ui --autonomy 0-4|off|ask|queue|plan|drive --why "…"    # the lead or the person, at or below the ceiling
radar stream set ui --autonomy-max 0-4                                      # the person only
radar patch config config --autonomyMax 0-4                                 # the person only: the global ceiling
radar stream set ui --pin | --unpin                                         # the person only
radar stream set ui --goal "…" --milestone "…" --done-when "…"
radar stream set ui --budget 20M/day
radar stream hold ui --why "…" [--until <date>] | radar stream resume ui
radar new "…" --backlog --why "…"                                           # backlog needs a reason
radar stream set ui --record-only off                                       # the person only: let level 3 or 4 act, not just record (later)
```

## First release (small)

1. **The replay first** (AGENTS.md's incident process): `test/incidents/stream-starved.ts` replays 2026-12-03 through the real code: three free workers, nine todo tickets blocked by a gate in backlog, the UI chain parked in backlog, a day of news that's all PR rounds. It asserts the lead hears "starved" and "dead chain" within a tick of each becoming true, and nothing more often than the rate limit. A second day replays the busy version: PR rounds fill every worker, the ui stream's lent reserve among them, and ui must still be reported starved. Watch both fail, then build.
2. **Cancelled checks aren't failures.** `checkState` in `src/forge/github/github.ts` reads every conclusion other than success, neutral and skipped as `fail`, so a run GitHub cancelled (usually superseded by a newer push) queues a round. A cancelled run isn't a pass either: it's ignored only when the same head has a newer run of the same check, and when it's the only run the check is `pending`, so a required check someone cancelled by hand never makes a PR look green. The replay covers both. It's the cheapest saving here and independent of the rest, and the wasted rounds it causes are what fill the borrowed workers above.
3. **Starved and dead-chain news**, routed by level, rate-limited and merged.
4. **Holds as a state** of a stream, with `radar stream hold|resume`.
5. **Goal, milestone and done-when** on a stream, in the briefing.
6. **Autonomy levels 0 to 2, the ceiling and pins**, enforced by the conductor and the policy, settable from the CLI, with `autonomy_set` events.
7. **Backlog needs a reason** for lead-filed tickets, and the "parked planned work" news.

Invariants to add (`src/invariants/invariants.ts`): no stream starts work above its level or ceiling; no ticket in a held stream starts; a starved stream that isn't held is reported within its window; no agent raises a ceiling or a pinned level.

## Next: everything the person says and does reaches Radar

Radar's prompt says that what the person says, anywhere, is its input, to turn into stream goals, holds, tickets, settings and rules. Two changes make the machinery match it.

**What the person says about a ticket goes to Radar, which decides what reaches the worker.** The person sets direction across many projects and often isn't following a given ticket closely; Radar is. So a comment the person leaves on a ticket (new: a comment box on the ticket's page, and `radar ticket comment <id> "…"`) goes to Radar, delivered with the person's next message or at the end of Radar's turn, never as a wake. Radar reads it against the ticket's state and does one of four things: passes it to the worker (`radar tell`), with what the worker needs to act on it ("the person asked for X; you're past that step, so do it as a follow-up commit"); folds it into the next run's brief; answers the person, when it's already done, already decided, or about another ticket; or turns it into what it changes (a new ticket, a hold, a re-brief). A worker deep in valuable work is interrupted only by what Radar has checked makes sense for it now. What the person chose to send to a worker themselves still goes straight to that worker, and Radar gets a one-line notice: `radar tell <id>` typed by the person, or the message box under a worker's live stream in the web UI (the fleet page shows every running worker's stream, each with its own box; it's the same `tell`). Review comments on a PR keep going into the PR's next round through the PR follower, and Radar gets a notice of each one the person wrote, so it can re-brief or hold the round.

*Considered: DeepSeek's "direct delivery"*, where a worker subscribes to its thread and the person's later messages skip the router. It cut their router's decisions by about 30% and its cache-read tokens by about 37%, with no change in speed. It fits a person who asked for that work and is following it; it doesn't fit a person who sets direction across many streams and wants Radar to filter. Their router only routes, so the hop added nothing there; Radar's hop adds judgement, which is the point. The cost is a few of Radar's tokens per comment, and no wake.

**What the person does directly reaches Radar.** Today it doesn't: `leadEvents` in `src/lead/wake.ts` drops every event whose actor is the person ("things the person did themselves aren't news"), except their inbox answers. So when the person cancels or requeues a ticket, edits a brief, changes a setting, or holds or re-levels a stream from the UI or the CLI, Radar doesn't hear it, and can refile what they cancelled or plan around a decision they've changed. The change: the person's direct changes become one merged "the person changed…" line in Radar's news, delivered with their next message or at the end of Radar's turn, never waking Radar on its own (the person is at the keyboard, and most changes need no reply). Replays first: the person cancels a ticket in the UI, and Radar must not refile it; the person comments on a running ticket with something it already did, and the worker is not interrupted while Radar answers the person; the person comments with a real change, and the worker gets it, with Radar's context, after its next step.

## Later

- Level 4 (`drive`) once plan passes' batches pass review at a good rate.
- Stream budgets dropping a stream to `ask`.
- The spend-ratio news.
- **Teams of leads.** Today Radar is the lead of every stream and every worker's lead. A **team lead** would lead one stream or project: its workers report to it, and it answers for that stream alone. Radar stays above every team lead, the one the person talks to and responsible for all of it, and the person stays above Radar. Because news, goals, holds, budgets and levels are all per stream, this needs one change: route each stream's news to that stream's team lead instead of to Radar. A team lead sets its own stream's level within the ceiling the person set; Radar sees every stream's digest and can override a team lead, but not the person. Worker prompts already say "your lead (today, Radar)", so they don't change.

## What's deliberately not here

- No timer that wakes the lead every N minutes "to check": that's the token burn this plan avoids. Every wake has a cause the code can name.
- No model deciding priorities on a schedule. The plan pass plans one stream's next batch when that stream needs one, toward a milestone someone set.

## Lessons from DeepSeek's super-agent design

[Exploring DeepSeek Super Agent Design](https://offloop.org/learn/exploring-deepseek-super-agent-design) (DeepSeek Harness team, 2026-11) and its prototype ([dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype)) describe the system closest to Radar: a persistent router the person talks to, and isolated workers that do the work. What it confirms, and what we take from it:

- **The ceiling is the person's attention.** "The ceiling for a single task is set by model capability; the ceiling for multiple tasks is set by human attention": one person follows three to five sessions. That's Radar's premise, and why this plan wakes Radar and the person only for decisions.
- **Radar doesn't do the work, and structure holds that, not a prompt.** Their single agent told to delegate didn't: with a neutral prompt it called no subagent in five runs, and even a delegation-first prompt kept one "small" task for itself. Their router has no execution tools. Radar's role has no edit or write tools; once its own session is in the usage ledger (plans/insights.md, 3c), Insights shows Radar's tokens and tool calls beside its workers', and a rising share is the warning.
- **Direct delivery**, considered and not taken: the person's comments go through Radar, which filters and adds context, because the person sets direction across many streams rather than following each ticket (the "Next" section above).
- **Batching.** Events that arrive while Radar is thinking are taken together in its next turn; Radar's merged news does this.
- **Context as a cache, recall by id.** Start with ids and summaries, inline what's likely needed, keep the rest behind a lookup; every object names the ids it relates to, and the model follows them hop by hop. Radar's briefing and `radar show` work this way: keep the briefing to ids and one-line summaries.
- **A watchdog for drift, not only liveness.** "Many failures do not involve a process crashing": their watchdog uses a model to judge whether workers make substantive progress and stay on the objective. Radar has the stuck detector, invariants, step-backs and starved news; what's missing is drift from a stream's goal and milestone. A cheap per-stream check beside the plan pass belongs in Later.
- **Short in chat, dense in deliveries.** Chat replies only when a decision or a result needs the person, kept short; PR bodies and handoffs carry the full, structured detail.
- **Where they're going** (not built there either): working inside GitHub issues and PRs instead of chat, the person intervening in or taking over a worker in real time, agents using credentials without seeing them (Radar's vault already does), and collaboration across instances.

Their numbers come from synthetic workloads with five runs each: reference points, not proof. Where Radar differs on purpose: their router only routes and adds no plan or acceptance criteria, while Radar writes the brief (the person asked for rigour, and small models need a plan: plans/small-models.md); and their workers serve one repository, while Radar's span many.
