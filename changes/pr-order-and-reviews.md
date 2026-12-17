### Added

- Radar can request your review on pull requests other people open that no person is reviewing, so each gets a review drafted for you. Switch it on with the **PRs nobody is reviewing** setting (`radar patch config config --prUnreviewed request`; off by default, since your team sees you added as a reviewer). An app or a team as reviewer doesn't count as a person. Radar waits 15 minutes for the author to name someone, asks once per pull request, and covers the ones opened after you switch it on. It leaves drafts, bots' pull requests and ones from people with no standing in the repo alone. GitHub, Forgejo and Gitea.
- `radar pr request-review` lists the pull requests nobody is reviewing, and `radar pr request-review <o/r#n>` requests your review on one, whatever the setting. Radar can run it too.
- `radar pr request-review <o/r#n> <login>` requests someone else's review, on any open pull request in your repos. It needs `prPowers` at `push-reply`.
- `radar pr order <owner/repo>` says what order to merge your open pull requests in. It test-merges the ready ones one after another in your clone, so you see which merge cleanly together, which will need a rebase after which, which need approval, and what blocks the rest. It makes no request to your git host's API and changes no checkout. `--base`, `--author` and `--json` narrow or reshape it.

### Fixed

- `radar pr drop` fully undoes `radar pr adopt`. A dropped pull request used to come back as one of Radar's own when it asked for your review, so no review could be posted on it. Now it's reviewed like any other, and its queued round is cancelled. For one that's already stuck, run `radar pr drop` on it again.
