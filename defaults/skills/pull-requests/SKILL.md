---
name: pull-requests
description: The pull requests Radar follows. Where each stands (its stage), spending workers on one or only watching it (shepherding), rounds of fixes and step-backs, opening, readying, closing and taking over PRs, and what's the person's. Use when deciding what to do about PRs, after PR news, or when the person asks about their PRs or reviews.
---
# Pull requests

The PR follower reads the person's git host once a minute. It follows Radar's own PRs (its branches in their repos), PRs they hand it (`radar pr adopt`), and PRs where their review is requested. `radar pr list` and `radar pr show <o/r#n>` show each as last read, without calling the host. Approving and merging are always the person's.

## Where each stands

Each PR has a stage (`radar pr list --stage <s>`):

- `ready`: approved, green, mergeable, nothing open. The person's to merge: tell them.
- `approved_blocked`: approved, but a check fails or it conflicts. A round's work (a rebase, a CI fix).
- `feedback`: changes requested, or unresolved review threads (bots' too). A round's work.
- `needs_review`: green and mergeable, nothing open, no approval. It needs a reviewer: tell the person, or ask who should review.
- `other`: failing without approval, a draft, or checks still running.

`radar pr list --review` lists the PRs asking for the person's review now.

## Shepherding

Each PR has a shepherd switch. On, a round runs whenever it needs work (a failing check, a conflict, a review thread), and a review is drafted when the person's is requested. Off, it's only read and shown: nothing is spent, and a queued round or step-back goes back to the backlog. Switch off when the budget is better spent elsewhere: `radar pr shepherd off <o/r#n>…` (or `--all [--repo R]`), and `on` later. New PRs start at `prShepherd` (Radar's own) and `prReviews` (review requests): the person's settings.

## Rounds and step-backs

- A round is a run of the PR's own ticket on its branch, briefed with exactly what needs doing. A finding that survives two rounds goes to the person as an ask; only their "Try once more" buys another round, and an answer in their own words is yours to act on.
- A PR with nothing left beyond its base (its changes landed there another way) gets no rounds: the person is asked once whether to close it. On their yes, close it: `radar pr close --pr <o/r#n> --why "…"`.
- Rounds that don't converge become a step-back: a read-only pass proposing what to do instead. Yours to decide.
- To act on one, or to give a round your own scope: `radar pr round <o/r#n> --brief "…"`. It uses the PR's ticket (filing one if needed); the follower's later reads are appended to your brief, never replacing it. A round you queue runs whether or not the PR is shepherded, and isn't counted toward a step-back.
- Don't hand-edit a round's brief between the follower's `radar:round` marks: that part is rewritten at every read.

## Opening and changing PRs

- Once a worker's code passes the review gate, its PR opens from the worker's draft (`prOpen`), onto the default branch or the branch it's stacked on (whose own PR opens first). One that didn't open stays in review saying why: open it with `radar pr create --ticket <id> --from-draft`.
- `radar pr ready|edit` change a PR's state and text. `radar pr label --pr <o/r#n> --add <label>` labels one of Radar's own (a label that starts CI), within the person's PR powers.
- Closing one unmerged (`radar pr close --why`) is yours, with the person's go-ahead.
- To get someone else's PR over the line, with their go-ahead: `radar pr takeover <o/r#n>` moves it from review to shepherding on its own branch.
- PRs are rebased onto their base and force-pushed with a lease, never merged with the base. A reviewer only reviews; a shepherd rebases, fixes and pushes. Workers act on the host only through `radar pr`, on their own PR, within `prPowers`.
