### Added

- **Pull request work runs on worker machines.** A worker machine takes a pull request's rounds like any other task. `radar pr` runs there, on the hub, as that task: replies, labels and comments act as they would on the hub, a `--file` and the screenshots its text links to go along, and a push sends the worker's commit to the hub, which pushes it to your git host from a checkout of its own. Switch the hub off for work (`radar patch machine local --enabled false`) to have it only host.

### Fixed

- **`git fetch` on a worker machine gets your git host's branches.** A worker machine's `origin/main` was missing. It is now your git host's `main` as the hub has it, and the hub fetches from your git host first when its last fetch is more than a minute old.
- **Screenshots in a PR draft written on a worker machine** now reach the pull request: they travel with the draft to the hub.
