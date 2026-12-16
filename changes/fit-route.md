### Added

- Radar can choose each task's model for you: among the models a role may use, it leaves out any the work can't use, then any whose cautious chance of doing the task (its p20, from the task's profile and what that model has shown) is below your floor, and picks the cheapest expected run, the run's cost plus the chance of a miss times what a miss costs. Easy, well-tested work goes to a cheap model that gets it right; hard work stays on the strongest. Every model that clears the floor keeps at least a 5% share, so Radar keeps learning about each one. It starts in **shadow**: tasks run as their role's list says, and Radar records what it would have chosen. `radar fit routing on` lets it choose; only you can turn it on, off or back to shadow.
- Floors you set, by a task's risk and by whether a test proves its work: 0.6 and 0.75 for standard risk, 0.85 and 0.9 for full risk, changed with `radar fit floor <standard|full> <strong|weak> <0.5-0.99>`. When no model clears the floor, the task still runs on the likeliest one, and Radar is told the work needs a plan or splitting first.
- `radar fit why <task>` explains each of a task's runs: every model weighed, its chance and its cautious chance, the floor, what a run costs and its expected cost, the pick, the runner-up, the chance the pick had, and what the other setting would have run.
- `radar fit compare` shows Radar's own choices, as recorded in shadow, against what ran: how often what ran passed, the estimated pass rate had Radar chosen, and how many tasks it would have sent elsewhere, so you can see whether turning it on would help before you do.
- A role can pin the effort every run of it thinks at, with `effort: high` in its file. When Radar chooses, it picks the effort too where a role's model leaves it open, among the levels it has learned numbers for; a pinned role keeps its own.

### Changed

- Modules that suggest which model a task tries first now work in turn instead of the first one winning: Radar's choice by fit, then experiments (which try a challenger among what that let through), then what a task's skills need. Each task's record of how its model was chosen keeps what each one said.
