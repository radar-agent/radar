### Added

- `radar deps --env <NAME>=<registry> -- docker build …` gives an image build your package registry's token under the name the build reads, for that one command. `radar deps -- pnpm <script>` takes it too. Agents can now build images that install private packages. The output never shows the token.
- `radar flow triggers` shows how many events each trigger read that day, how many it passed over, and why.
- Switching a pull request on (`radar pr shepherd on`, `radar pr adopt`, or the web UI) says when it names no issue and its repo needs one, so you can file it before the first round.

### Changed

- Agents can no longer stop programs by searching for them. `pkill`, `killall`, `fuser -k` and `kill $(pgrep …)` are refused for every agent, and the agent is told to stop the process id it started.
- An event trigger skips only its own workflow's tasks. It used to skip events on every task that any workflow ran, which is nearly all of them. Work that one of your workflows files can now start another. A chain that comes back round to a workflow that's already in it stops there.
- Work is graded the same with a pull request and without one (`outcome-2`). A change without one used to fail when a single review sent it back, so `radar fit` said nothing could do ordinary tasks. Radar grades your history again after the upgrade, in the background, then learns abilities again from the new grades.

### Fixed

- A failed build of your base branch is no longer reported as green. Radar now reads every check on a merge, and waits for every CI run on that commit to end. A cancelled run counts as not finished.
- A job that lost its runner is run again, instead of being reported as a failed build or starting a round.
- Work keeps starting while GitHub or another service is slow or down. The conductor used to wait for each of them before it started anything.
- When an agent working on a pull request asks a question, no new round starts until it's answered, and the reviewer isn't asked to look again. The answer then restarts the work.
- The conductor, the web UI's server and the hub start again after a crash, or after something else on your computer stops them. A conductor stopped that way used to stay down until someone noticed. Run `radar stop` and then `radar` once after upgrading, so their tabs pick this up.
- The guardrail reads commands inside `"$(…)"`, loops and conditions like any other command. It used to miss some of them.
- Usage counts a request's full output for Claude Code runs whose transcript kept only its first few tokens.
