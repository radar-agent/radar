# Changelog

All notable changes to Radar. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `radar pr diff [--files]`: a pull request's change from its base, read from git in Radar's clone. `radar pr show --body` adds its description, read with each full read (GitHub and Forgejo/Gitea).
- `radar list --stream <name|general>`, `--parent <epic>` and `--branch <glob>`.
- The groundwork for Radar as a small core plus modules that can each be taken out (`docs/ARCHITECTURE.md`, "Modules"; `docs/plans/modules.md`). `radar doctor` names a module that couldn't load and why; the rest of Radar keeps working without it.
- The groundwork for Radar as a small core plus modules that can each be taken out (`docs/ARCHITECTURE.md`, "Modules"; `docs/plans/modules.md`). `radar doctor` names a module that couldn't load and why; the rest of Radar keeps working without it. Evals is the first module: its hourly invariant check, news, Home items, commands and permission rule are all in `src/evals/`, and `radar eval invariants` and `radar eval ack` now come last in `radar help`'s agents section.
- The groundwork for Radar as a small core plus modules that can each be taken out (`docs/ARCHITECTURE.md`, "Modules"; `docs/plans/modules.md`). `radar doctor` names a module that couldn't load and why; the rest of Radar keeps working without it. Invariants is the first module: the hourly check of Radar's own processes, news, Home items, commands and permission rule are all in `src/evals/`, and `radar eval invariants` and `radar eval ack` now come last in `radar help`'s agents section.
- The groundwork for Radar as a small core plus modules that can each be taken out (`docs/ARCHITECTURE.md`, "Modules"; `docs/plans/modules.md`). `radar doctor` names a module that couldn't load and why; the rest of Radar keeps working without it. Invariants is the first module: the hourly check of Radar's own processes, news, Home items, commands and permission rule are all in `src/evals/`, and `radar eval invariants` and `radar eval ack` now come last in `radar help`'s agents section. Services are the second module: Radar runs without them, and the lead is then told nothing about them. Opening an outgoing message's full context in the inbox now shows the message (it showed "no flag").
- Screenshots and recordings in pull requests. An agent links a file it captured as ordinary markdown (`![After](/tmp/shots/after.png)`), and Radar uploads it to the repo's `radar-media` branch and rewrites the link before the text goes out: in a PR opened from a worker's draft or `radar pr create`, and in `radar pr edit`, `comment`, `reply` and `review`. Files are checked by their contents (PNG, JPEG, GIF, WebP, MP4, MOV, WebM, up to 25 MiB), and one bad file sends nothing. A review drafted for you keeps copies of its pictures and uploads them only when you post it. Workers whose change people see now put before and after screenshots in their draft (a **Screens** section), reviewers show what's wrong, and shepherds show a fix. GitHub and Forgejo/Gitea both host them (`Forge.attach`).

- Checks you leave red: a repo's `ignore_checks` (Settings, **Checks you leave red**, or `radar repo set <repo> --ignore_checks "nightly-audit,Deploy / *"`) names CI checks that fail on purpose. Radar starts no round, step-back or question on them, and a pull request red only on them counts as green. Ask Radar ("ignore that failing workflow") and it sets it for you; it adds one only when you ask.
- Radar is reminded of decisions it has left waiting: a worker's question, a proposal or work assigned to it, once it has waited 15 minutes and then at most hourly, so a missed news line doesn't leave it for days.
- `radar repo env <repo> NAME=<template>`: variables each checkout's agent gets once its services are up, so a worker needs no `export` for its database. `${RADAR_PORT_BASE}` and the checkout's other variables fill in, and `{port:<service>:<port>}` is the port Compose published. Person-only, like the other checkout steps.
- Radar clears what finished tasks leave in Docker: on a checkout's release, containers and stacks an agent named for its task, with their anonymous volumes; on the ten-minute Docker check and at start-up, those of any task no checkout holds, images tagged for a done or cancelled task, and unused volumes of Radar's own compose projects. Workers are told to use the checkout's compose project. A `docker_leftovers` event records each sweep.
- Opening a PR outside a run (the inbox, `radar pr create --ticket`) borrows an idle checkout of a stream that lends when its own group's are busy, and one opened from its draft that found every checkout busy opens by itself once one frees. The error names who holds each checkout.
- `radar pool` shows whose each checkout is (General or a stream).

### Changed

- When a merged pull request's base build goes red, the ticket Radar gets says what else it knows: the same check failing on open pull requests, or on an earlier merge's build. A later base build that's green is added to it.
- While a connection is held, Radar's briefing names it ("nothing starts on claude/subscription until …") instead of saying no workers start, and lists what each worker role starts on now, or that it waits.
- The news Radar gets as its turn ends says to reply with exactly `—`, where it's read, instead of leaving that to its standing instructions. Its instructions also say: a bug in Radar itself goes to you as a question, never as a ticket no worker could do; withdraw a question that no longer needs you (`radar delete ask`); and while workers are held, file the work as a ticket instead of doing it in chat.
- `radar status <id> done|cancelled --why "…"` keeps the reason as the ticket's close reason.
- `radar ask --ticket <id>` from outside that ticket's run says the ticket carries on, instead of that it waits on the answer.
- `radar patch` applies all of a patch or none of it, and a refused one says nothing was changed. `radar patch ticket` takes `--accept "…"` (once per criterion, replacing the list), as `radar new` does.
- `radar show <id>` takes any id: an ask's, a source's, a rule's, a decision's and so on show as `radar get` shows them, instead of "no ticket".
- A `radar` command given a flag it doesn't read says so on stderr after it runs (`radar list ignored --colour …`), so a filter it doesn't take can't pass for one that worked.
- Radar ends a turn spent only on news with a one-dash reply (`—`) instead of no message, which some harnesses (pi) can't do.
- Findings that survive two rounds on a pull request go to Radar first, in one question per pull request, and come to you when Radar passes them on or hasn't answered within `askLeadMs`. None is asked while a step-back on the pull request is open, and switching its shepherding off withdraws the question.

### Fixed

- An agent's Python (or Node, Ruby…) fed to its interpreter by a heredoc is no longer read as shell: `if i>0:` was refused as a write to a file named `0`. A refused write now names the path.
- A pull request's stage catches up after Radar replies on it, resolves a thread, comments or reviews: the next read is a full one. Resolving a thread doesn't change what the cheap read compares, so an approved pull request could stay in "feedback" and be left out of `radar pr list --stage ready`.
- `radar pr show` counts checks you leave red apart from failing ones, so its count agrees with what the pull request waits on.
- Answering **Close it** on a superseded pull request now closes it. Nothing used to act on that answer.
- Radar's own answer to a question, given from its session, no longer comes back to it as news that you answered.
- A pull request that couldn't open after review because the PR below it in a stack needed a checkout and none was free now opens by itself once one frees, as one opened from the inbox does.
- The review gate no longer passes a change no reviewer reviewed. When no code-reviewer can run, the change goes to review saying so, with nothing pushed or landed, and it's reviewed when it's handed back again.
- Accepting a pull request's step-back with a new brief (`radar proposal accept <id> --brief "…"`) queues the pull request's next round on that brief. It used to put the read-only step-back back in the queue, where it could only propose again. Accepted without one, its recommendation goes to the next round. Rejecting one now closes it too, and the rounds resume.
- A task whose branch was named after its Radar id (`radar/rd-…`, from before branches were named by title) can open its pull request again: if the branch was never pushed, Radar renames it to a title-based name first, and tasks stacked on it follow. A `branch_renamed` event records it.
- A worker's question about its own task no longer frees its checkout while the agent still runs there: the checkout goes back to the pool when the agent exits.
- A branch name made from a title such as "Ask for a reason…" no longer has the shape of one of Radar's ids (`ask-reason`), which made Radar refuse to push it.
- The secret scan no longer stops a run on a line that a merge brings in unchanged from the default branch, and names the file of each hit.
- `radar events --kinds <kind>` for a kind that isn't news says to look it up with `radar get event --kind`.
- A check that ran more than once on the same commit is judged by its newest run: a failure a later run passed no longer queues rounds or puts the pull request in your inbox.
- `radar pr rerun` re-runs a failing check past the first 50 a pull request lists, where it used to say there was nothing to re-run.
- A pull request whose failing check is left to you no longer reads "approved and green: ready for you to merge": it says which check fails, as its stage does.
- A bot's reply to Radar's answer on a review thread (CodeRabbit re-running its analysis) no longer brings the thread back as work; a person's reply still does.
- Radar wakes its lead again after the lead's turns end. Claude Code draws a suggested next prompt, faint, in the empty input box, and Radar read it as your unsent text, so it never typed its wake line and news waited for your next message, sometimes all night. The lead's screen is now read with its styling, and faint text in the box counts as empty. Radar also never presses Enter on a box holding only a suggestion, which could send it as if you'd written it, and a wake line no longer counts as delivered because an identical earlier one is still on screen.
- A checkout step that fails on one branch no longer stops a repo's work. A step that needs a file only newer branches have (a `compose.yaml` on the base, say) failed on older branches, and each failure took the machine off the repo for up to four hours, so on a single machine none of the repo's tasks ran. Now the first failure holds back only that task. The machine is taken off the repo only when the step fails for a second task too and another machine can take the work. Radar's news says which it was, and the settings skill tells Radar to check a step works on the branches with work queued before proposing it.
- A connection at a limit that doesn't say when it resets, such as a Codex workspace spend cap or Grok out of usage, no longer lets a worker through every 30 minutes to fail the same way. Each try that meets the limit again doubles the wait, up to 8 hours, and the hold's news says to run `radar resume <connection>` once you've raised it.
- An agent working in a checkout gets the checkout's `COMPOSE_PROJECT_NAME`, so `docker compose` in its shell uses the checkout's own project instead of one named after the folder. Its `RADAR_PORT_BASE` already came through.
- The usage ledger counts Claude Code's compaction calls, which it records beside a run's subagents rather than in the transcript. A run that compacted came up about 1% short of its total, and invariant `usage-complete` reported it.

## [0.2.0] - 2026-12-08

### Added

- A workstream that runs dry plans its own next batch (autonomy 3, `plan`, now the default). After 10 minutes with nothing ready or running, the conductor files a short read-only **plan pass** on the new `stream-planner` role. It runs on the stream's own workers and picks up to six items: backlog tickets to queue, proposals to accept, and new tickets toward the stream's goal or milestone, with blockers where order matters. Radar checks the batch before the pass ends and refuses a bad one with every problem listed, so the planner fixes it. Radar hears what was queued without being woken. Planning no longer waits on Radar's own session, which a usage limit, a busy conversation or unsent text in its tab could hold up for hours. A pass that finds nothing isn't repeated until the stream changes. A stream with nothing to plan from (no backlog, proposals, goal or milestone) goes to Radar as before. To keep a stream planned by Radar only, run `radar stream set <name> --autonomy queue`.
- Radar works across Google Drive, Docs, Sheets, Slides and Calendar, with your access. `radar google search "<words>"` finds files by name or text, `templates` lists your templates and letterheads, and a file is named by its URL, id, name or part of one. `read` gives a Doc, a Sheet (CSV) or a deck as text. `edit` changes a Doc, and a `.docx` template becomes a Google Doc in its copy. `outline`, `json` and `batch` read a file's structure and send Google's own requests, for layout and styling. There are also commands for Sheets (`sheet`, `sheet-write`, `sheet-append`…), Slides (`slides-new`, `slides-add`, `slides-fill`), Drive (`copy`, `move`, `mkdir`, `upload`, `export`, `trash`) and Calendar (`events`, `free`, `event`, `invite`). Sharing a file and inviting guests email other people, so they wait for your OK.
- `radar google doc --title … --body <file>` writes a new Google Doc in your Drive and prints its link: Markdown becomes Docs formatting, or with `--template <name|id|url>` Radar copies a Doc of yours (a letterhead, say) and fills in `{{title}}` and `{{body}}`. `--folder` says where it goes. `radar google read <url>` reads a Doc as text, and `radar google notes` lists your latest meeting notes. Google's sign-in now asks for `drive.file` too (create files, and change only those): run `radar connect google` again to grant it, and enable the Google Docs API for templates.
- Radar's briefing has a **Connected services** section: each connected service, what it gives, the commands Radar may run on it and its MCP tools. A service that isn't connected isn't mentioned.
- Slack (`radar connect slack`): Radar as its own Slack app, made from its manifest. Your DMs to it are your direction, as if typed in its tab; anyone else's DM or mention, and replies in its threads, reach Radar as requests to weigh. `radar slack watch #channel` has it read a channel: a triage pass (the new `triager` role, in the ingest tab) turns requests and problems there into proposals and promises into commitments, each quoting its message. Radar writes with `radar slack dm`, `reply` and `post`.
- Intercom (`radar connect intercom`): customers' new messages are triaged into proposals labelled `customer`, only on configurations known not to train on what they're sent, with emails, phone and card numbers masked first and customers named by their Intercom id. `radar intercom search`, `conversation` and `customer` look them up (Radar's and a researcher's); `radar intercom reply` writes a reply that always waits for your OK, and `radar intercom note` an internal note that goes at once.
- Messages Radar sends wait for your OK when others will read them: they come to your inbox under **Messages**, with what they answer, to send, edit and send, send back with a note, or drop, and Radar hears which. A DM to you, or a note only your team reads, goes at once. `radar services set <id> --grant <verb>=auto|ask|never` changes it (yours alone); anything that would appear as you always asks.
- Services are modules: each built-in one is a folder (`src/services/<id>/`) that declares its setup, check, brief, actions and sources, and Radar makes the rest from that: `radar connect <id>`, `radar <id> <verb>` commands in `radar help`, who may run them, and what Radar is told. `src/services/README.md` says how to add one.
- `radar events --wait --kinds a,b` (or `--skip-kinds a,b`): only news of the kinds chosen ends the wait, so a PR settling doesn't wake a lead waiting for workers. What it shows is still all the news.
- A pull request with nothing left beyond its base (its changes landed there another way) gets no more rounds or step-backs: Radar asks you once, per commit, whether to close it. Forges report how many files a PR changes (`changedFiles`) for it.
- Before a worker starts on anything tied to a pull request (its round, a step-back, a review, work stacked on its branch), Radar asks the git host once whether the PR is still open. Merged or closed: nothing starts, no attempt is spent, and the ticket goes to Radar's backlog to decide, with news saying which PR. A git host that doesn't answer doesn't hold the work up. Forges answer it with one light request (`prState`).
- What starts a shepherd round: `prShepherdOn` (Settings, **Pull requests**) checks any of **reviews** (threads and requested changes), **checks** (failing CI) and **conflicts** (with being behind), all three by default. Each pull request can have its own with `radar pr shepherd on <pr> --on reviews,conflicts` (`--on default` goes back to the setting) or the checkboxes on the Pull requests page. A finding of an unchecked kind is shown, left to you, and spends nothing: no round, step-back or question.
- A shepherded pull request is followed until it's merged and the build of its merge commit on the base is green: its ticket waits in review, then closes. A red build goes to Radar's backlog naming the failing checks and the commit, with news; a build that doesn't pass or fail within 24 hours closes the ticket with a note. Forges read it with one light request (`mergeBuild`).
- A superseded pull request (its change already on the base through another PR or commit) is caught at its round's hand-back, by the worker's `superseded by <PR or sha>` or by test-merging its head onto the base in the worker's checkout: Radar asks you once whether to close it, and runs no rounds on it until you answer. Rounds' briefs say how to report it.
- General can be held: `radar stream hold general --why "…"` stops new work no workstream matches from starting, for when only some streams' work should run, and `radar stream resume general` ends it. The hold is kept in the config as `generalHold` and shows in `radar stream`, Radar's briefing and General's page.
- `radar stream hold <name> --all` stops everything in a stream, rounds on its open PRs included; without it a hold stops new work only. Each hold records who held it.
- Holds can't be missed in the web UI: a banner on Home, the stream's page and the Pull requests page, and a badge on the Workstreams list and on each PR a hold covers, each with why, who, since, until (or until resumed), the scope and a Resume button.

### Changed

- The docs at radar-agent.dev are rewritten so someone new can tell what Radar is and what each part does, with the exact commands, settings and limits still there for developers. Radar is described as a whole: organize your projects and workstreams, choose where a person decides, let agents drive the rest, while Radar builds up what it knows about your world and records every step. There's a new **Insights** section (usage and cost, the event log, and where your data goes: what leaves your machine and to whom), pages of their own for Slack, Intercom, Google and Linear/MCP, interactive explainers (one task start to finish, the autonomy levels, a map of where your data goes), and screenshots regenerated from a demo operation by one command.
- The default autonomy is 3 (`plan`). An existing `config.json` keeps the level it has: `radar stream set general --autonomy plan` moves General, and every stream without a level of its own, to 3.
- Google's sign-in asks for Drive with your access (`drive`) and your calendar's events (`calendar.events`), in place of `drive.file`: run `radar connect google` again, and enable the Sheets and Slides APIs in your Cloud project.
- A service's commands are the person's and Radar's: another role may run only the reads its service names it a reader for, refused in code whatever the harness.
- A stream hold stops new work, not follow-through on PRs already open: rounds, reviews and step-backs on a held stream's open PRs still start, unless it's held with `--all`. A PR whose rounds a hold stops names the hold first in what it waits on ("held: stream x until 00:00 — why"), in `radar pr list`, `radar pr show` and on the Pull requests page. The invariant `held-stream-starts-nothing` allows that follow-through.
- A stream whose open work all waits on you (PRs handed back for your review or merge, questions to you) isn't reported starved.
- Radar can't queue work in a held stream (General included): filing a ticket into todo there, or moving one to todo, is refused with the hold's reason and how it ends. Your own queuing still goes through and waits for the hold.
- An epic is filed in backlog whatever status it's given, never starts, and closes from backlog once its children are done. Moving an epic to todo, or making a queued ticket an epic, is refused with what to queue instead (its children).
- The review gate's two reviewers are the first two models in the code-reviewer's routes that can run; the rest of the list are fallbacks, used when one is switched off, held or fails. Codex fills a place the list leaves open when it's set up.
- A ticket's attempts count failed runs in a row: a run whose work went through the review gate starts the count over.
- The inbox offers **land on** its base for reviewed work that lands locally, in place of "done without a PR".
- A pull request with shepherding off isn't followed: still read and shown ("not followed"), but no rounds, asks or news about it, not even that it's ready to merge or merged.
- A PR round that ends `already-done` goes to Radar as a proposal, and no round runs on the PR until it's decided. The findings that round had aren't handed to another round, even once Radar agrees; a new commit or comment is new work, and rejecting the case puts them back. Shepherding stays on: Radar never turns it off by itself. A new invariant, `already-done-not-rerun`, flags a follower round that re-hands such a finding, or one queued on a merged PR.
- With shepherding off, a pull request's ticket is done once its work is handed back, instead of waiting in review.

### Removed

- The Codex service (`radar services set codex --auth …`): the review gate's reviewers are the first two models in the code-reviewer's list, and Codex reviews when it's in that list, like any harness.

### Fixed

- New PRs being only watched can't go unnoticed. While **Shepherd new PRs** is off, a banner on Home and on the Pull requests page says who switched it off and when, names Radar's PRs that need work and get no rounds, and has a button to switch it back on. Radar's briefing says the same, and Radar asks you before switching it back on. On the Pull requests page, the controls now read **All listed on/off** (only the PRs shown) and **Shepherd PRs opened from now on**.
- `radar get event` searches the whole event log: `--kind`, `--actor`, `--ticket` and `--since 7d` filter before the limit, so an old change behind newer events is found. A command given a flag it doesn't take refuses it and says what it does take: `radar events --since` points to `radar get event`, rather than being ignored.
- Approved PRs are no longer announced "ready for you to merge" again after every push to their base: mergeability GitHub is still working out leaves a ready PR ready, and a PR is announced at most once per commit.
- Answering a PR finding's "what should happen?" in your own words no longer buys it another round: only choosing "Try once more" does, and words alone go to Radar to act on.
- An ask with the same question as one still open on the same ticket returns that ask instead of filing a second.
- Grok Build on a Cursor plan that's out of usage is read as a usage limit: its connection is held and the ticket loses no attempt.
- A quick death (dead in seconds, nothing spent) right after another on the same connection costs its ticket no attempt, whatever the agent said, and quick deaths alone never park a ticket. Invariant `quick-deaths-never-park` watches it.
- A reviewer whose connection hits a limit or cap mid-review can still review on another connection, and only a Codex model that reviewed keeps the Codex service out. A review by one reviewer alone says so in its `gate` event.
- Accepting an `already-done` or `propose` proposal on work that lands locally no longer closes it with its commits unreviewed and off the trunk: it goes back for one hand-back through the review gate, then lands. The inbox's **done** on an old proposal decides it the same way. A new invariant, `local-done-is-landed`, flags a local ticket gone done with commits not on its base.
- A ticket parked behind a review step-back goes back on the queue once the step-back is decided or closed by any path (accepted, rejected, done or cancelled), with the step-back's recommendation or the reason in its handoff; `radar proposal accept --brief` on a step-back rewrites its ticket's brief. Its review rounds count again from the step-back, so it isn't stepped back on at once. The lead's briefing lists tickets waiting on a step-back, and the invariant `stepback-decided-releases` flags one left waiting.
- A merged or closed pull request closes everything Radar held open for it, on every read, even when the read that saw it close failed half-way: its ticket and tickets on its branch (done if merged), its step-backs and reviews, and asks about it. Follow-ups stay. A new invariant, `merged-pr-leaves-nothing-open`, flags anything left.
- `radar pr create` finding the PR already open no longer turns shepherding back on for it.
- A PR whose mergeability isn't known yet waits on "the git host is still working out mergeability", on every git host.
- `radar trunk status` lists a ticket as waiting to land only when it has commits of its own.
- A worker no longer starts on an epic left in todo.
- "N todo tickets are blocked by …" counts only the tickets that blocker still holds up, not those behind a done or cancelled ticket it once blocked.
- General isn't reported starved while it has work running, only when it has nothing ready or running.

## [0.1.1] - 2026-12-04

### Added

- PR stages: every followed PR is sorted into ready to merge, approved but blocked (a failing check or a conflict), waiting on feedback (changes requested or open threads, bots' included), green and needing a reviewer, or other. The PRs page has a tab for each, and a "Your review" tab for PRs where your review is requested; `radar pr list --stage <stage>` and `radar pr list --review` filter the same way, and `radar pr show` names a PR's stage.
- Skills for the lead (planning, workstreams, roles, models, workers, landing, pull requests, settings, memory), loaded when needed with `radar skill <name>`. `radar skill list` shows them all, and `radar skill stats` shows how often each was loaded, by which roles, against how often each role started.
- Git host adapters: each forge (GitHub, Forgejo and Gitea, GitLab) is one adapter in its own folder under `src/forge/`, listed in `src/forge/registry.ts`; `src/forge/README.md` says how to write one.

### Changed

- A role has one description: what it's for, what it's best at and its limits. `--use-for` is gone (put it in `--description`); a role file with a `use_for` line reads it as the rest of its description, and its next edit writes them as one. The Roles page has one box for it.
- The lead's operating prompt is shorter: the how-to for each part of its job moved into skills.
- `radar pr adopt`, `show` and the other commands that take a PR's URL also take Forgejo's and Gitea's (`…/pulls/<n>`).

### Fixed

- GitHub reads are paged and batched, and a batch GitHub's gateway drops (a 502 or 504) is read again in halves, so following many PRs no longer times out.
- A followed PR's stored read keeps its mergeability, so a PR in conflict gets a round and a green one settles.
- A checkout borrowed for a push or for opening a PR is given back when the process holding it dies (a restart during a pre-push hook), instead of staying leased with nothing in it. The conductor does it on its next tick, and `radar doctor` names any it finds, including ones left by earlier versions once they're an hour old.
- Opening a PR no longer fails with "Cannot read properties of undefined (reading 'repository')" in a terminal that forces colour (`CLICOLOR_FORCE`, `GH_FORCE_TTY`): Radar asks `gh` for plain output, and says so when it can't read what `gh` printed.

## [0.1.0] - 2026-12-04

The first public version of Radar.
