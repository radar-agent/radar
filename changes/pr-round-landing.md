### Fixed

- Radar no longer tells itself a pull request's round "passed review and lands locally, but Radar couldn't land it" when nothing tried to land it. A round on a PR works the PR's own branch, so it has nothing to land; the false line came back after every round (rebase script or model) on a PR whose ticket was assigned to Radar, about ten times an hour, and buried real failures. Radar now hears "couldn't land it" only from an actual landing failure, with its reason.
- A pull request's rounds count as the PR's work everywhere, even in a repo or workstream that lands its work locally (such as the rounds on a local trunk's own pull request): their worker is no longer told its work is never pushed, `radar land` refuses them, and Radar never tries to land them on a trunk.
- When a script role fails (for example a rebase script that hits a conflict), Radar now hears which script, the command that failed, and that the next role in line takes the work, instead of nothing at all.
