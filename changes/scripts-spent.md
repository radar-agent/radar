### Fixed

- Two script roles on one stage no longer take turns on work neither can change. A script that ran on a task isn't chosen again until an agent has run on it or its work has moved (a push, a new commit on its pull request); a rebase script that pushed can still run again when the base moves. A PR that conflicted and failed a check ran a rebase script and a triage script in turn for eight rounds before this.
- A workflow rule's `labels=` now tests the pull request's labels too, so a label a script puts on the PR (`needs-fix`) is one a rule can send to a fixer.
- A script's PR round is no longer counted as a round of fixes: two of them no longer hand a PR's findings to Radar as "still failing after two rounds of fixes".
- Accepting a worker's proposal now lifts the plan it argued against: the change isn't sent back for touching files outside the plan, until a new plan or brief is written. Accepting a `propose` tells the worker to carry out its proposal before it hands back; accepting `already-done` ships what's there.

### Changed

- The rebase example in the workflow docs routes only `behind` to a script, and `conflict` to an agent.
