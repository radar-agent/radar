---
name: pull-requests
description: The pull requests Radar follows. Where each stands (its stage), spending workers on one or only watching it (shepherding), rounds of fixes and step-backs, opening, readying, closing and taking over PRs, and what's the person's. Use when deciding what to do about PRs, after PR news, or when the person asks about their PRs or reviews.
roles: [lead]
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

`radar pr list --review` lists the PRs asking for the person's review now. `radar pr show <o/r#n> [--body]` is one PR as last read; `radar pr diff <o/r#n> [--files]` is its change, from git, so you don't need `gh` for it.

`radar pr request-review` lists other people's open PRs that no person is reviewing (apps and teams don't count); with `<o/r#n>` it requests the person's review on one, and a review is drafted at the next read. Their team sees the request, so run it when they ask, or want unreviewed PRs covered. With `prUnreviewed` at `request` (the person's setting) Radar does it by itself for new ones (news `pr_review_requested`).

To request anyone else's review, name them: `radar pr request-review <o/r#n> <login>` (any open PR, within `prPowers`; it notifies them, so on the person's word).

## Merge order

When the person asks what to merge first, run `radar pr order <owner/repo> [--base dev] [--author me]`: ready PRs in the order to merge them, which need a rebase after which, which need approval, and what blocks the rest. It test-merges them in the clone from your last read, so don't rebuild it from `gh` and file lists. It can't see two PRs that merge cleanly and still fail together: say so when they touch the same rules or tests.

## Shepherding

Each PR has a shepherd switch. On, a round runs whenever it needs work of a kind that starts rounds on it, and a review is drafted when the person's is requested; it stays on until the PR is merged and the build of its merge on the base is green (Radar never switches it off). What starts a round is `prShepherdOn` (the person's setting: reviews, checks, conflicts by default, and behind, for a base that must be up to date, when they turn it on), or the PR's own `radar pr shepherd on <o/r#n> --on reviews,conflicts` (`--on default` to follow the setting); findings of other kinds are shown and left to the person. Off, it isn't followed: it's only read and shown, nothing is spent, a queued round or step-back goes back to the backlog, and you hear nothing about it (no ready-to-merge news, no asks, no news when it merges). Switch off when the budget is better spent elsewhere: `radar pr shepherd off <o/r#n>…` (or `--all [--repo R]`), and `on` later. New PRs start at `prShepherd` (Radar's own) and `prReviews` (review requests): the person's settings.

## Rounds and step-backs

- A round is a run of the PR's own ticket on its branch, briefed with exactly what needs doing. Findings that survive two rounds come to you in one ask per PR (none while a step-back is open). Answer it when you can (a stale run, a check the person leaves red, a finding already settled): `radar answer <ask> 1` gives each one more round, with any guidance; option 2 leaves them on the PR. Pass it on when it's the person's call (`radar ask escalate <ask> --why "…"`); left alone, it goes to them after askLeadMs. Only "Try once more" buys another round; an answer in words is yours to act on. When the person says to ignore a failing check or workflow, add it to the repo's list: `radar repo show <repo>` for what's there, then `radar repo set <repo> --ignore_checks "<existing>,<check name>"` (the list is replaced, so keep what's there; `*` matches anything, e.g. `Deploy / *`). Use the check's name as `radar pr show` prints it. Add one only when the person asks, never on your own judgement; when you think a check should be on it (red on the base on every PR), ask them.
- A PR with nothing left beyond its base (its changes landed there another way) gets no rounds: the person is asked once whether to close it. On their yes, close it: `radar pr close --pr <o/r#n> --why "…"`.
- A round whose worker hands back `already-done` is a proposal: decide it (`radar proposal accept|reject <id> --why`). No round runs on the PR until you do, and the findings that round had aren't handed to another even after you accept; rejecting puts them back.
- A superseded PR (its change already on the base: the worker's `superseded by …`, or Radar's test-merge at its hand-back) asks the person once whether to close it, and no round runs until they answer.
- After a shepherded PR merges, its ticket waits on the base build of the merge commit. Red, it's yours in the backlog (`pr_base_build` news names the failing checks and commit): file a fix onto the base or a revert, then close it. Rounds never run on a merged PR.
- Rounds that don't converge become a step-back: a read-only pass proposing what to do instead. Yours to decide. Rounds before a PR waited only on people or the merge queue don't count toward one.
- Once everything a person asked for in their review is addressed (threads resolved, outdated or answered, and a round pushed since), the PR waits on their re-review: Radar re-requests it once, with a comment listing what changed (`prRerequest`; news `pr_rerequested`), and spends no rounds on it while it waits. `radar pr show` names who it waits on and whether they were asked. To ask again by hand, or someone else: `radar pr rerequest <o/r#n> [<login>]` (default: everyone whose latest review requests changes). A refusal from the git host comes to you as news; ask the reviewer on the PR then. A PR in its base's merge queue waits there, and no round touches it. When the queue takes it out (a check failed on the merge group, or it didn't merge), that's a finding: the PR isn't ready (`dequeued`), and a round goes to it with the merge group's failing checks. Putting it back in the queue is the person's, or auto-merge's.

## Merged or closed

- When a PR merges or closes, Radar closes what it held open for it: its ticket and tickets on its branch (done if merged, cancelled if closed), its step-backs and reviews, and asks about it. Follow-ups (related to, or discovered from, its ticket) stay; queue or cancel them yourself.
- Before a worker starts on anything tied to a PR, Radar checks the PR is still open. If it merged or closed first, nothing starts and the ticket comes to you in the backlog, saying which PR and how: cancel it (`radar status <id> cancelled`), or re-brief it onto another base and queue it. Once you queue it again, it starts.
- To act on one, or to give a round your own scope: `radar pr round <o/r#n> --brief "…"`. It uses the PR's ticket (filing one if needed). Your brief is kept as the PR's round guidance, apart from the follower's reads, which go under it and never replace it. A round you queue runs whether or not the PR is shepherded, and isn't counted toward a step-back.
- Your brief goes to the next round a model runs: a round a script role runs (a workflow's rebase) leaves it waiting, and the round is queued again for a model at once. Once a model's round ends without an error, it's used and done; the next round is briefed from the follower's read alone. `radar pr show` lists a brief that's still waiting.
- Text you add to a round's ticket brief, outside the follower's `radar:round` marks, is kept the same way (removing it withdraws it). Don't hand-edit between the marks: that part is rewritten at every read.
- Every `radar pr` command that acts on a PR reads its state from the git host first: one that merged or closed since the last read is refused, saying so. `radar pr show` doesn't call the git host; each line says how old its read is.

## Opening and changing PRs

- Once a worker's code passes the review gate, its PR opens from the worker's draft (`prOpen`), onto the default branch or the branch it's stacked on (whose own PR opens first). One that didn't open stays in review saying why: open it with `radar pr create --ticket <id> --from-draft`. A branch that's already pushed opens with no checkout; one that needs a push and finds every checkout busy goes first for the next one that frees, and opens by itself.
- `radar pr ready|edit` change a PR's state and text. `radar pr label --pr <o/r#n> --add <label>` labels one of Radar's own (a label that starts CI), within the person's PR powers.
- Closing one unmerged (`radar pr close --why`) is yours, with the person's go-ahead.
- To get someone else's PR over the line, with their go-ahead: `radar pr takeover <o/r#n>` moves it from review to shepherding on its own branch.
- PRs are rebased onto their base and force-pushed with a lease, never merged with the base. A reviewer only reviews; a shepherd rebases, fixes and pushes. Workers act on the host only through `radar pr`, on their own PR, within `prPowers`.
