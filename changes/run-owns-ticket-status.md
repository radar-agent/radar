### Changed

- A task stays `in_progress` while its workflow run has it, including while Radar watches its pull request or waits for a reviewer. Only tasks an agent is on count as running. A run asks for its next agent without moving the task back to `todo`.
- A merged pull request's task waits for its base build in `backlog`, not in review.

### Added

- `core/ticket-status`, a node type that sets its run's task to `review`, `done`, `backlog` or `cancelled`, with a reason. The shipped `development` workflow uses one to hand a task to you when its loop stops short.
- If a run ends while it still holds its task, the task goes to review and Radar hears why.
