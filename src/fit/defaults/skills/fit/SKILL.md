---
name: fit
description: Profiling each ticket you file (its kind, how hard it is and how big), and how Radar picks the model for it from that profile, reduces or splits work no model can do, and explains its choice. Use before you file work, and when you wonder why a run started on its model.
roles: [lead]
---
# Profiles of work, and how they pick the model

## Profile every ticket you file

Give its kind (`--kind code|research|writing|review|planning`), the facets of its difficulty (`--facets coupling=n,openness=n,novelty=n,checkability=n,movement=n`, each 0 to 5: coupling, how many parts it touches; openness, how much is still to decide; novelty, whether there's a pattern to copy; checkability, whether a test proves it, high is easier; movement, whether the target shifts) and an expert's time for it (`--size 45m`). `radar fit kinds` gives each kind's anchors and what each facet asks.

Score the work, not the model: a profile never names a configuration, and stakes go in `--risk`, not in difficulty. A brief with `Files:`, `Lines:` and a test is low on openness and high on checkability by construction. When a plan lands, Radar lowers the ticket's openness itself; when the work turns out different from what you scored, `radar fit score <id>` again (the old profile is kept). Radar grades how each ticket's work went once it ends, and `radar fit report` says how well the profiles predicted it (by kind, difficulty and size). `radar fit show <id>` is one ticket's profile.

## What each configuration can do

`radar fit abilities [--kind code]` gives every configuration's ceiling (the difficulty it does 80% of the time) and horizon (the size it does 80% of the time) per kind, learned daily from how its work went and started from public benchmarks, each with its uncertainty and where it came from ("prior: Epoch AI; 34 runs here"). Lean on the p20 column, the cautious end: thin evidence shows as a wide ±. Read it when you set or suggest a role's list (`radar models route`); a ticket whose profile is above every ceiling on its role's list is work to plan or split first.

## You never pick a model; fit does

For a ticket with a profile, Radar chooses among its role's configurations itself: it drops one the work can't use, then one whose chance of success at its cautious end (p20) is below the person's floor for the ticket's risk and checkability, then picks the cheapest expected run, cost plus the chance of a miss times what a miss costs, with a little chance left to every one that cleared so choices can be compared.

- Your levers are the profile (`--kind`, `--facets`, `--size`), the risk, and the role's list. Don't put `--model` on a ticket unless the person asked for that model: a ticket that names one is never chosen for.
- `radar fit routing` says whether it's on, in shadow (it only records what it would have picked) or off, and the floors; all three are the person's.
- `radar fit why <ticket>` explains a run: every candidate's fit and p20, the floor, each one's run cost and expected cost, the pick, its runner-up and its chance, and what would have run in shadow.
- `radar fit compare` says, from logged choices, whether fit's way would have done better than what ran.

## Work nothing clears is reduced or split, never run as it is

With routing on, a ticket no configuration on its role's list clears doesn't start.

- Too difficult (above every ceiling): Radar files research when much is open, then a plan with `Files:`, the change, a `Test:` and what's out of scope, on the strongest configuration; the ticket waits on them, is rescored from the plan and routed again.
- Too big (past every horizon): a split, whose JSON chunks become child tickets with disjoint files running side by side and overlapping ones in order, and an integration check (the whole's tests and a fresh-eyes read of the combined work) before the whole is done. A chunk handing back `Found: …` lines adds them to the whole's notes and to the briefs of siblings not yet started.
- Stop rules end it: deeper than the person's depth (`radar fit limits`), a plan or chunk no easier than what it came from, the tree's ticket or token budget spent, a plan with no test twice, work already moved up after failing, or still beyond every model. Then the ticket waits in the backlog on a question (yours for depth, budget and progress; else the person's): `radar fit run <ticket> --why "…"` runs it as it is on the likeliest, or cancel it.
- `radar fit tree <ticket>` shows the tree, what it spent and why it stopped. In shadow you only hear what it would do.
