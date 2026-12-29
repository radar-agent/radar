# Git hosts (forges)

A forge is wherever a repo's pull requests live: GitHub (`github/`), Forgejo and Gitea (`gitea/`), GitLab (`gitlab/`, recognised but not followed yet). Each is one adapter (`ForgeAdapter`, `adapter.ts`) in its own folder, listed in `ADAPTERS` (`registry.ts`). An adapter declares facts about its forge (what it's called, how it's reached, which hosts it is without being connected) and builds the `Forge` that talks to it (`forge.ts`). Everything else is core and the same for every forge: which repo goes to which host (`hosts.ts`), one Forge in front of them all (`router.ts`), connecting hosts (`manage.ts`), webhooks (`hooks.ts`), checking what goes out (`outbound.ts`), and the PR follower above it all (`src/prs/`). Nothing outside an adapter's folder asks which forge it is: it asks the adapter.

`ADAPTERS` is one of core's registries, the pattern Radar's modules follow (`docs/ARCHITECTURE.md`, "Core and modules"): an adapter fills in a contract, and core reaches it only through the registry. Git hosts aren't a module themselves: core and the PR follower (`src/prs/`) reach them through the registry, and the follower becoming a module of its own is planned (`docs/plans/modules.md`, step 3). Like a module, an adapter keeps everything about its forge in its own folder.

Connecting a host, for people: `docs/site/automation/pull-requests.mdx` and `radar forge add`. This page is about writing an adapter.

## What every adapter must do

`test/forge-contract.test.ts` checks these for every adapter in `ADAPTERS`, a new one included.

- **Serve config kinds.** `kinds` are values of `forges[].kind`, listed in `FORGE_KINDS` (`src/lib/config-sections.ts`, where config.json is checked). Every kind has exactly one adapter. One adapter may serve close relatives and tell them apart by the kind it's given (Forgejo and Gitea differ in a few `caps`).
- **Say what it's called and how it's reached.** `label(kind)` is what people read ("Forgejo"). `auth` is `token` (an API token in Radar's vault, named by the entry's `secret`, which core then requires and reads for you) or `login` (the forge's own CLI login, so Radar holds no token; an entry's `user` picks one of that CLI's accounts).
- **Build a Forge, or refuse.** `connect({kind, host, url, user, token})` returns the `Forge` for one host, without making a request: the first call does. It turns its forge's JSON into Radar's types (`PrSnap`, `Thread`, `Check`) and says in `caps` what it can't do natively, doing the nearest thing instead (a reply as a new comment at the same line, a resolved thread as a marker). An adapter whose forge Radar doesn't follow yet sets `follows: false`, and its `connect` throws a `ForgeError`: its repos are still recognised, their branches push, and `radar doctor` says why there are no PRs.
- **Read one PR's state.** `prState(pr)` on the `Forge` returns `OPEN`, `MERGED` or `CLOSED` with one light request (null when there's no such PR). The conductor asks it before starting work tied to a PR.
- **Read a merged PR's build on its base.** `mergeBuild(pr)` returns the commit the merge left on the base (merge, squash or rebased commit) and its whole build so far: every check on it, whatever page it's on, and as pending any CI run on it that still has jobs to start or was cancelled. A build that isn't over must never read as passed; null when the PR isn't merged. The follower asks it until the base build of a shepherded PR's merge is green or red.
- **Say who it is there.** `who(o)` reaches the host and returns the account's name, or throws with why (`radar forge test`, and adding a host, which tests before it saves).
- **Name its webhook events.** `hookEvents`, in the forge's own words, for `radar forge hook`. Signature checks are core's (`hooks.ts`), for every forge's headers.
- **Host a file.** `attach(repo, {name, bytes})` puts a screenshot or recording on the repo's `MEDIA_BRANCH` (one commit per file, with `MEDIA_COMMIT` as its message, kept apart from every PR's commits) and returns a URL that shows it to whoever can read the repo. Use the forge's own upload where it has one that needs no PR. GitHub commits through its git data API and links by commit; Forgejo and Gitea through the contents API.
- **Mark trust.** Anyone can comment on a public repo's PR. Set `trusted` on each comment and review from what the forge says about the author's standing (an owner, member, collaborator, or app installed on the repo), so a stranger's text is shown and never turned into work. Leave it off only when the forge doesn't say.

## What an adapter may also do

| Capability | Declare | Without it |
|---|---|---|
| Hosts it is unasked | `publicHosts`: hosts that are this forge with no entry, each to the host Radar calls it (`ssh.github.com` → `github.com`). The first adapter's first public host is the default forge, for a PR on no repo Radar knows | a host is this forge only once you connect it |
| Hosts found on this machine | `knownHosts()`: more hosts it is with no entry (the hosts `gh` is logged in to, so a GitHub Enterprise server needs nothing) | as above |
| Nested groups | `nested: true`: a repo can be `group/sub/app` | a remote whose path isn't `owner/name` is no repo on it |
| A real request budget | `rateLimited: true`: its poll's `rate` is a budget to pace by (GitHub's hourly points) | its `rate` is ignored, and the poll keeps its usual pace |
| How much a PR changes | `changedFiles` on the full read's `PrSnap`: files changed against the base (0: nothing beyond it) | Radar can't tell a PR whose changes are already on its base, and keeps rounds going on it |
| Which checks are required | `required` on each `Check` of the full read | every failing or running check holds up the merge, so an optional one shows a PR as blocked |
| Failures that are the runner's | `infra` on a failed `Check` from `details` and `mergeBuild`: why the failure isn't the code's (the job never started, lost its runner, or failed checking out or setting up) | a failure on the runner starts a round, or goes to the lead as a red base build, instead of being run again once |
| Re-running failed checks | `caps.rerunFailed` and `rerunFailed`. Where the forge refuses while the rest of the run is still going, throw `StillRunning` with what it did re-run and the checks still waiting: the follower tries those again once the run has ended | a refused re-run counts as one the forge can't do, and the failure gets a round |
| Changes `updatedAt` misses | `counts` on the light read's `PrSnap`: checks by state and open threads, as one string | a check that finishes while another is red isn't seen until something else on the PR changes |
| A PR's description | `body` on the full read's `PrSnap` | `radar pr show --body` says it hasn't been read |
| Re-requesting a review | `requestReview(pr, logins)`: asks those reviewers to review the PR again (GitHub's and Gitea's re-request button). Radar calls it once every change a reviewer asked for is addressed, and for `radar pr rerequest` | the PR still waits on the reviewer, and `radar pr rerequest` says the host can't re-request: ask on the PR |
| PRs nobody is reviewing | `othersPrs(repos, {since})`: other people's open PRs, newest first, with who is asked by name or has reviewed (`bot` for an app; a team isn't listed) and whether the author has standing in the repo (`trusted`: false when the forge can't tell). Needs `requestReview` too | Radar can't request the person's review on them |
| The merge queue | `queued` from `mergeability`: the PR is in its base's merge queue | a queued PR's red checks or open threads still start rounds, and a push takes it out of the queue |
| Merge queue removals | `dequeued` on the full read's `PrSnap`: the queue's latest word on the PR was taking it out, on the head it has now. Its `reason` (`failed_checks`, `merge_conflict`, or `other` for anything else, such as by hand), and the merge group's `checks`, with `summary` on each failure where the forge says. GitHub reads the queue's events on the PR's timeline, and the merge group's check runs through its Actions run on `gh-readonly-queue/<base>/pr-<n>-…` | an approved PR the queue keeps taking out shows as ready, and no round starts on it |
| Setup problems | `problem(host, entry)`: why a host can't be used as it stands (its CLI isn't logged in there), for `radar doctor`. A missing token is core's to say | `radar doctor` reports the host as ready |
| Words for the Git hosts page | `setup` (how to connect one: where its token comes from) and `hookNote` (what the host must allow before its webhooks reach Radar) | the page shows no hint |

The `Forge` it builds also declares `caps`: replying in a thread, resolving one natively or by marker, re-running failed checks, drafts natively or by title prefix, and whether it reports review requests. The PR follower, the shepherd and the review rounds read `caps`, never the kind.

## What core does for every adapter

- **Routing.** `forgeRepoOf` reads a repo's fetch remote the way git and ssh do (`remote.ts`: insteadOf rewrites, ssh aliases), finds the entry you connected for that host and owner, or an adapter that knows the host unasked, and gives the repo its kind. `ForgeRouter` sends each repo's calls to its host's Forge, polls each host only about its own repos, merges what they say, and prefixes a non-default host's ids (`git.home.lan@<id>`) so an action comes back to the right one.
- **Tokens.** For a `token` adapter, core reads the entry's secret from the vault and passes it to `connect` and `who`; a token pasted on the Git hosts page is tested before it's stored. The token is never written anywhere else.
- **What goes out.** Every title, body, reply, comment and review passes `outbound()` before any adapter sees it.
- **Screenshots and recordings.** Markdown links to local media files are found, checked by their bytes and rewritten by core (`media.ts`); the adapter's `attach` only hosts the bytes it's given, under the name it's given, on `MEDIA_BRANCH`, and returns the URL to link.
- **Failures.** A host Radar can't connect to (no token, an adapter that doesn't follow PRs) gets a Forge whose every call fails with why, and the other hosts carry on.

## Adding an adapter

1. Make `src/forge/<name>/`, with the forge's client (`<name>.ts`, a class implementing `Forge`) and `adapter.ts` exporting the `ForgeAdapter`. Nothing outside the folder changes except the two lines below.
2. List it in `ADAPTERS` (`registry.ts`), and its kinds in `FORGE_KINDS` (`src/lib/config-sections.ts`).
3. Run `node --test test/forge-contract.test.ts`. Then write tests for its translation (a fixture of the forge's JSON in, Radar's `PrSnap` out), like `test/forge.test.ts` does for Forgejo's review comments.
4. Update the docs: `docs/site/automation/pull-requests.mdx` (what it supports) and the "Forges" paragraph in `docs/ARCHITECTURE.md`.

If it needs something core doesn't offer, grow `ForgeAdapter` or `Forge` (and the contract test) rather than adding a special case outside the folder.

## GitHub's read-only agent token

One GitHub feature lives in `github/` but is used outside it: the read-only token agents may hold for `gh` (`github/read-token.ts`, the `agentGithubToken` setting). It's a GitHub setting, not part of following PRs, so the contract test lists its importers by name.

## Verifying safely

Don't point a test at a real forge with your own account. The adapters' translation is tested against recorded JSON shapes; the router, the follower and the rounds against `FakeGitHub` (`test/fakes.ts`) and the simulator (`test/sim.ts`). To try an adapter live, run a throwaway forge (a local Forgejo in a container is how the Gitea adapter was checked) with `RADAR_HOME=<scratch dir>`.
