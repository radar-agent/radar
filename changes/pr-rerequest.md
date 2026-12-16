### Added

- Radar asks reviewers to look again. Once everything a person asked for in a review that requests changes is addressed (each of their threads resolved, outdated or answered, and a round pushed since), Radar re-requests their review through your git host, once per review, with a comment listing what became of each thread and the commits since. It waits until no round is queued or running, never re-requests a bot, and acts only on its own pull requests with `prPowers` at `push-reply`. The **Ask reviewers to look again** setting (`prRerequest`, on by default) turns it off. Radar's lead hears of each re-request, and of a git host refusing one.
- `radar pr rerequest [<o/r#n>] [<login>]` re-requests a review by hand, by default from everyone whose latest review requests changes. GitHub, Forgejo and Gitea can; a git host that can't says so.
- A pull request waiting only on a re-review, or sitting in GitHub's merge queue, is settled: `radar pr show` says who it waits on and whether they were asked, and the **Pull requests** page shows "awaiting re-review" or "in merge queue". The work type's states gain `awaiting-rereview` and `merge-queue`.

### Fixed

- A pull request whose fixes were all done but whose reviewer hadn't looked again no longer gets more rounds on the old review, and no longer steps back as "not converging": waiting on a person isn't failing. Rounds before the pull request last waited only on people or the merge queue don't count toward a step-back, so a later conflict gets a round instead. A new invariant, `stepback-not-waiting-on-people`, flags a step-back that counted them.
- Radar no longer starts rounds on a pull request in GitHub's merge queue, where a push would take it out of the queue.
