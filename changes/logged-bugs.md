### Added

- `radar ask list` lists the questions agents asked, and `radar ask show <ask-id>` prints one with its answer. Typing either used to file a new question, which could also push an earlier answer out of the task's handoff. Answers now stay in the handoff until a run hands the task back.

### Changed

- When a reviewer requests changes a second time, on something new, the pull request gets a round for it. Radar used to read it as the first request coming back, and stepped back. The limit of three rounds still applies.

### Fixed

- Agents can use Linear's reading tools again (`ListIssues`, `RetrieveEntities`, `QueryIssueActivity`) when Linear is set to read-only. Radar now reads the first word of a tool's name however the name is written. Tools that change something are still refused.
- A rebase waiting to start is no longer dropped when another pull request merges. GitHub takes a moment to work out conflicts again after a merge, and Radar read that as nothing left to do.
- A cancelled check no longer starts a round on a pull request with more than 100 checks. Radar reads the rest of the checks, so it also names the one that failed.
- Radar waits to re-run a failed check until the rest of its CI run has ended. GitHub refuses before that, and Radar spent a round on it.
- The brief a task was built from is no longer taken as guidance for its pull request's rounds, so a rebase done by a script isn't followed by a model's round with nothing to do.
- An agent with no shell, such as the writer, hands back with its last message, and all of it is kept. A mention of `radar done` in a sentence no longer counts as a failed hand-back.
- A usage limit no longer counts against a model in experiments, tuning and the scorecard.
- `radar now` no longer says the conductor isn't running while it's busy with a long pass.
