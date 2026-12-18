### Fixed

- Accepting a worker's proposal (`radar proposal accept`, or **done** on it in the inbox) no longer closes finished code with its pull request unopened. A task whose own commits haven't shipped goes back for one hand-back through the review gate, which opens its PR, or lands it when it lands locally.
- A worker or script role that hands committed work straight to done (`radar done --status done`) now goes through the review gate like any other hand-back, so its PR opens. Script roles get `$RADAR_PR_DRAFT`, where they write the PR's draft.

### Changed

- A task is done only once its work has shipped. `radar status <id> done` is refused while the task's own commits are in no pull request (or, for work that lands locally, not landed), with how to ship them. Close it anyway with `radar status <id> done --unshipped "where its work went"`; the reason is kept with its history. The invariant `done-is-shipped` replaces `local-done-is-landed` and covers pull request work too.
