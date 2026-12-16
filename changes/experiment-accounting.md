### Added

- `radar improve try <role> --models "<configuration> …" [--type <kind>] --why "…"` tests other models for a role, best first, against the one it tries first now, without writing a copy of the role. The configurations needn't be on the role's list, but each must be switched on. `--type` keeps the test to one kind of work; a winner goes first for that role and kind. You, Radar or the tuner may start one.
- `radar improve` shows, for each connection experiments ran on this week, what share of its tokens they used, and this month's spend against your monthly cap when you've set one.

### Changed

- The exploration budget is a target, not a rule that can be broken: once experiments reach it on a connection, challengers get no more work there, and when they went well past it Radar tells you (once a week per connection) instead of reporting a broken invariant. The `improve-within-budget` invariant is gone.
- Kinds of work in the scorecard and in experiments come first from the step a run was when it isn't the task's own work (`pr-round`, `plan`, `stepback`, `stream-plan`, `pr-review`), then from labels and the title as before, and the rest is `build` (or `research` outside a repo) instead of `other`. Tests and changes kept for `other` work now apply to `build`. A module can name a task's kind itself.
- Trying a different role on the review gate's review or verify step is refused with the reason: they end with an answer, not a task that's handed back or fails, so there's nothing yet to judge a test by. Change their role in a workflow instead.

### Fixed

- While a test's challenger can't run (its connection hit a usage limit, or it's switched off), Radar gives it no tasks. A task meant for the challenger that started on the usual model anyway counts for the usual model: it no longer counts as the challenger's result, its spend, or a task the challenger already ran, so a challenger's held connection no longer makes the budget look spent while nothing was tested.
