### Added

- With Radar choosing models (`radar fit routing on`), a task no model a role may use can do is no longer sent to a worker anyway. Too hard for every model: Radar files research when much is still open, then a plan on the strongest model with the files, the change, the test that proves it and what's out of scope, and scores the task again once the plan lands, so it runs on a model that can do it. Too big for any model to finish in one go: Radar asks the strongest model to split it into parts with separate files, runs parts that share no files side by side and the rest in order, and closes the task only after an integration check runs its tests and reads the combined change. A part that hands back lines starting `Found:` adds them to the task's notes and to the instructions of the parts that haven't started.
- Rules in code stop the breaking down: no deeper than the depth you set, no step that leaves the work no easier or no smaller, one budget of tasks and tokens per task, a part that failed twice moves to a stronger model before anything is split again, and work still beyond every model is never pretended at. When a rule stops it, the task waits in the backlog with a question in the inbox (its profile and what was tried): run it as it is, or cancel it.
- `radar fit tree <task>` shows what a task was broken into, what it spent and why it stopped; `radar fit run <task> --why "…"` runs it as it is once a stop rule has asked (you or Radar only); `radar fit limits` shows the depth (default 2, at most 3) and budget (12 tasks, 20 million tokens), and only you can change them with `radar fit limits --depth --tickets --tokens`.
- In shadow, Radar tells the agent you talk to what it would have done ("would reduce", "would split") and runs the task as its role's list says.

### Changed

- The planner role now plans for any model a task was too hard for, not only small models, and splits work too big for one run into parts when its instructions ask.
