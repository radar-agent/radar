### Changed

- Every task's development loop is now a run of its development workflow. Tasks Radar was already working on are taken up where they are: when their agent hands back, when they're claimed, or when their pull request needs a round. After a pull request steps back, its run waits for the step-back's decision and then follows the pull request again.

### Removed

- Radar's built-in code no longer runs the loop beside the workflow. `radar workflow set --loop`, `radar flow loop <task> code|graph|shadow` and `radar flow shadow` are gone. `radar flow loop <task> restart` starts a stuck run again from where its task is, and each decision the loop makes is still recorded with its facts and limits.

### Added

- `radar doctor` warns when nothing runs the development loop, such as when the flows module is removed. An agent's work then waits in review, marked as unchecked, and pull requests are only read.
