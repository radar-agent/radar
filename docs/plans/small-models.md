# Plan: getting real work out of small models

Status (2026-12-03): steps 1 to 3 built (`src/conductor/small.ts`, `defaults/roles/planner.md`, replay `test/incidents/small-model-rounds.ts`); 4 to 6 proposed.

## The problem

A small or local model is cheap per token and fine at bounded work: answering a question, a code search, editing docs. It's poor at judgement: staying in the scope it was given, picking the simple fix, using names that exist, handing back when it's done. On code, every one of those misses becomes a review round on a frontier model, and review rounds are what cost.

One day of a local model on code (2026-12-03):

- one ticket ignored the scope the lead set and invented a schema key: three review rounds and a step-back, then a frontier model finished it (~1.35M tokens of review, ~3.6M to finish);
- one ran 70 minutes without handing back, then built a shared parser for a two-line fix, which review rejected;
- one committed on another PR's branch, was rejected, and its PR description took two more frontier rounds.

About 6M frontier tokens went into reviewing and rescuing three tickets a frontier model would have done for 3 to 5M. Docs and research on the same model were fine.

The lesson: don't hand a small model a judgement call, and catch its misses with code before they reach a model.

## The design

### What counts as small

A configuration is small when the person tags its model `small` on the Models page, or when it's a model on a server they run (a local model), unless tagged `frontier` (`isSmall`). Nothing is guessed from a model's name.

### 1. A frontier model plans, the small model types (built)

When the conductor would start a code ticket (a repo, a role that changes files) on a small model and the ticket has no plan, it files a **plan ticket** instead (role `planner`, read-only, frontier tier, never run on a small model) that blocks it. The planner makes the judgement calls and hands back a spec:

```
Files: src/vendors.ts, src/vendors.test.ts
Lines: 12

Change: …   Test: …   Out of scope: …   Facts: the names it depends on, with file:line
```

The code ticket then runs on the small model with the plan in its prompt and a short checklist (do only what the plan says, commit only on this branch, hand back as soon as the tests pass). A planner that finds the work isn't for a small model hands back `--outcome propose`, and the ticket moves to a frontier model without the small one trying.

A plan costs a fraction of a review round, and it's where the scope, the simple fix and the right names get decided. For a change too small to be worth one (a one-line docs fix), the lead writes `Files:` and `Lines:` into the brief and no plan is filed. Whether planning pays on small tickets is for step 6's numbers to show.

### 2. Code checks before any review (built)

On every hand-back, before the gate sends anything to a reviewer (`checkChange`):

- the commits are on the ticket's own branch (any model; a detached checkout at the branch's commit is fine);
- with a plan: every changed file is one the plan names (a directory ending in `/`, or a glob, for new files);
- with a plan: the change is near its planned size (at most twice it, or 30 lines over, whichever is more).

A miss goes straight back to the worker with what to fix (`check_failed`), and no model reads the change. Tests and types are left to the repo's pre-push hook, as now.

### 3. Move to a frontier model early (built)

A ticket leaves small models (`escalate`: label `escalated`, the pin cleared, small models skipped from then on) when:

- a run on one passes `smallRunMinutes` (25 by default): stopped, commits kept, no attempt spent;
- its change fails the code checks a second time;
- one review on it is blocked: the round runs on a frontier model, not a second and third on the small one;
- its planner says it isn't small-model work.

### 4. Spend the small model's own tokens on retries (proposed)

A local model's tokens are free. Before handing back, let it run the plan's test and loop until it passes, and try a second time when the checks fail, so retries cost its time, not frontier review. Needs the plan's test command to be something Radar can run in the checkout (the repo's steps), and a cap on loops.

### 5. A prompt for small models (proposed)

Small models get worse as the context grows. A small-model variant of each role that changes code: shorter, a checklist, the spec, few rules, no long background. Today they get the full role plus the checklist (`SMALL_NOTE`). The lead's `box-coder` role (its checklist for the local model) feeds this: one prompt with one checklist, folding `SMALL_NOTE` and the role's together rather than stacking both.

### 6. The cost each configuration causes (proposed)

The table above was worked out by hand. The usage ledger can charge review, rescue and finishing runs to the configuration whose work caused them: frontier tokens caused per ticket, by role and configuration, on the Insights page and in `radar models brief`. That's the waste line in `docs/plans/insights.md`, and it lets routing follow the numbers: the small model gets the kinds of work where it pays for itself. The first number to show: frontier tokens per small-model ticket, its plan included, against the same kind of work done directly on a frontier model.

## Decisions

- **Small by tag, or by running on your own server.** A name says nothing reliable about a model.
- **Plans are read-only frontier passes, filed as tickets**, like step-backs: visible, cancellable, and their cost shows in the ledger.
- **One blocked review is a small model's last.** The second and third rounds were where the cost was.
- **The branch check applies to every model.** Committing on another branch is never right.
