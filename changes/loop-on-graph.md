### Changed

- Radar's development loop runs on the `development` workflow. Each new task gets a run of it when first claimed, and its nodes check, review, open the pull request, land and queue rounds through the same code as before. Edit `development` (`radar flow edit development …`) and the next task runs that way. Tasks already under way finish on the code. See [Radar's own development loop](/docs/automation/flows#radars-own-development-loop).

### Added

- Every limit in the loop is a setting on its node, with today's value when unset: reviewers and which models review, what blocks a review, review timeouts, draft pull requests, pre-push hook retries and which findings start a round, beside the limits that were already there. `gateScope`, `stepBackSkip`, `prShepherdOn` and `prOpen` stay the defaults.
- `radar workflow set <name> --loop graph|shadow|code --development <flow>` chooses, per workstream or repo, who runs new tasks' loop and which development workflow they run. `radar flow loop` shows who runs each task's loop, and `radar flow loop <task> code` moves one task back to the code mid-flight.
- `radar flow dry-run <name> --ticket <id>` walks a version on what a recorded task's loop did, and says whether it takes the same path.
- The loop's node types work in other workflows that give them a task: from `core/ticket-ready`, or a `ticket` input. `radar flow shadow` now compares both ways: when the workflow runs the loop, the code's rule answers beside it.
