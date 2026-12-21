### Changed

- A failing check the git host says failed on its runner before any of the code ran (it never started, or failed checking out or setting up) runs again once on its commit before Radar spends a round on it (`pr_rerun`). A second failure on the same commit is a round as before. The watch node's new `rerun` param sets which failures run again first: `infra` (the default), `all` (every failing check, once, which covers flaky specs and cancelled shards), or `none`.
- When the repo's pre-push hook refuses a push after the review passed, Radar runs the push (and the hook) again once before sending the change back to its worker (`push_hook_rerun`), so a flaky spec costs a minute instead of a round. The deliver node's new `hookRerun` param sets how many times (default 1; 0 for none).
