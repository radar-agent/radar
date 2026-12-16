### Added

- `radar pr show` lists the round brief waiting for a PR's next round a model runs, and each line from Radar's read says how old it is ("read 4m ago").
- The invariant `round-guidance-reaches-a-model`: a PR's round guidance is used only by a round a model ran and handed back.

### Changed

- A hand-written round brief (`radar pr round --brief`), and text written into a round ticket's brief, is kept as the PR's round guidance, apart from Radar's reads: rewriting the read never drops it, and it goes to the next round a model runs. Once a model's round hands back, it's done.
- Every `radar pr` command that acts on a PR (round, comment, reply, resolve, review, edit, label, ready, rerun, close, skip, push-rebased, push-fast-forward) reads the PR's state from the git host first, and refuses one that merged or closed since Radar's last read, saying so.
- Opening the PR of a branch that's already pushed (`radar pr create --ticket`, a draft's PR from the inbox) needs no checkout. One that needs a push and finds every checkout busy goes first for the next one: new work leaves a free checkout to it, and it's tried again as soon as one frees, not every two minutes only.

### Fixed

- A round brief the lead wrote was dropped when a workflow gave the round to a script role (a rebase) and the next read rewrote the brief, and text appended to a round's brief was wiped by the next round's brief.
- `radar pr show` and `radar pr list --all` showed a merged or closed PR as open, mergeable and waiting on feedback.
