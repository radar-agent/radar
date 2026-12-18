### Added

- Workflows in a language of typed nodes: an agent's task, shell commands with no model, a question for you, a choice by a rule, a wait, a signal, a group run side by side, a loop with a limit, another workflow, and triggers by hand, on a schedule or on an event. `radar flow guide` explains the language, `radar flow types` lists the nodes, and the Flow page draws each workflow with its numbers, problems and runs.
- Every save of a workflow is checked whole first, and every problem says where it is and how to fix it. A save that drops a node must name it (`--removes`), and one made from an older version than the newest is refused. Change one by operations with `radar flow edit`, or save a whole document with `radar flow set`.
- Every version is kept, with why and what it should change (`--hypothesis`). One version is live: `radar flow promote`, `radar flow rollback`, `radar flow restore` and `--draft` move it.
- A workflow can have a goal: the share of runs that reach some ends, or a run's median cost or time, with a target. `radar flow numbers` shows how each version does, and how each node ends, how long it takes and what it costs.
- Radar changes a workflow's settings and roles at autonomy 3, and its structure at 4. Below that it asks you. A workflow you lock is yours alone.

### Changed

- Flows saved in the step format become workflows the first time the conductor runs after the update. Runs of the old format still under way are stopped, and Radar is told which. A flow that loops back to an earlier step can't be converted: Radar is told, and its old version stays until it's rewritten with a loop.
- Run ids start with `wr-`. `radar flow run`, `stop` and `resume` take the new ids.
