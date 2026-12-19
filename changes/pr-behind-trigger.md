### Changed

- A pull request that is behind its base, with no conflict, no longer counts as a conflict, and starts no round by default. It's a finding of its own, **behind**, which you can add to `prShepherdOn` (or a pull request's `radar pr shepherd on … --on`) where the base requires up-to-date branches and nothing else updates them. A merge queue tests each pull request on top of the base anyway, and your git host can update a branch itself. Such a pull request shows as approved but blocked, waiting on the branch to be updated.
