# Architecture

Radar has four parts. Each owns one job and talks to the others through the database (`~/.radar/radar.db`, SQLite in WAL mode).

```
            tickets + relations + events                        Herdr workspace "radar"
 you ─────► (src/tasks)  ── ready queue ──► conductor ──────────► tab "conductor"  (the loop, its log)
 lead ────►                                 (src/conductor)        tab "logs"       (radar logs --follow)
                                             │ place on a machine    tab "rd-4f2a9k"  (radar work → agent on its
                                             │ pick a configuration                    configuration)
                                             │ claim + lease          tab "rd-81bc0d"  …
                                             ▼
                                     checkout pool (src/pool)           PR follower (src/prs): reads the forge,
                                     ~/.radar/pool.noindex/<repo>/      queues rounds on Radar's own PRs
                                     slot-<n>
```

Around that core:
- **Models** decide what each agent runs on, in four layers: harness, connection, model and effort ([MODELS.md](MODELS.md)).
- **Machines** decide where it runs: today this one.
- **The review gate** checks a worker's code before anyone sees it.
- **The lead** plans the work with the person and steers it.

## Everything lives in one place

`~/.radar/` (or `$RADAR_HOME`) holds:

- `radar.db`: tickets, relations, events, repos, slots and workers.
- `config.json`: settings, including which models may be used (`catalog`) and which each role runs on (`routes`).
- `context/<id>.md`: long-form context per ticket.
- `logs/<proc>.jsonl`: one structured log per process kind; `logs/workers/<ticket>-<epoch>.log`: what each worker's run printed (`radar peek`).
- `ui-token`: the web UI's session token (owner-only), kept across restarts so an open page keeps working.
- `pool.noindex/<repo>/slot-<n>`: the reusable checkouts.
- `trash.noindex/`: slots waiting for `radar trash empty`.
- `bin/radar`: a shim so agents in any tab can run `radar`.

Radar creates nothing outside this directory except git branches and worktree entries in the repos you add.

## Layers

`src/` is five layers, lowest first. Each folder is in exactly one, and a module imports only its own layer or a lower one, never a higher one:

| Layer | Folders | What it is |
|---|---|---|
| lib | `lib` | What everything stands on: the home, `config.json` and the shapes of its sections (`config-sections.ts`: a configuration's grammar, the catalog, a forge host), effort levels, logging, time, running a process. No records. |
| data | `data` | The database: the connection, migrations, one adapter per table and the queries (below). Dumb CRUD: it imports nothing but `lib`. |
| domain | `tasks`, `pool`, `memory`, `identity`, `roles`, `secrets`, `machines`, `usage`, `settings`, `inbox`, `resources`, `prs`, `forge`, `services`, `herdr`, `harness`, `policy`, `context`, `ingest`, `learn`, `voices`, `styles`, `render`, `stance`, `review`, `evals`, `onboarding` | The records and their rules (tickets and runs, the pool, memory, PRs, asks, the four layers of models, the policy engine), pull requests (the follower, rounds, step-backs), the outside world (the git hosts, one adapter each; connected services; Herdr's tabs), and what is built from the records: an agent's context, a one-shot agent run (`runRole`), the lead's briefing, the review gate, the invariants. No loop and no worker. |
| orchestration | `conductor`, `lead`, `node`, `hook` | The processes that run unattended and drive agents: the conductor and the worker's run, the lead's sessions and news, worker machines, and the hook every agent's tool call goes through (`src/hook/hook.ts`, `radar hook`). |
| interfaces | `cli`, `ui` | How people reach Radar: the command line and the web UI's API. Nothing imports them, but `radar ui` starting the UI's server. |

The rules, all in `test/architecture.test.ts` (`LAYERS` and `RULES`), each with why:

- **No import up a layer.** The graph is what Node loads: `import`/`export … from`, a bare `import "…"`, and `await import("…")`. `import type` is erased before the code runs, so a lower layer may name a higher one's type, as when it implements an interface the higher one declares (Herdr's `Launcher` for the conductor). A dynamic import counts like a static one: it may defer a load, never hide a reach upward.
- **No import cycles**, at any layer: a module in a cycle can't be loaded, read or tested without the others. The test prints each cycle as a path.
- **SQL only in `src/data/`**, and `src/data/` imports nothing in `src/` but `src/lib/`, types included.
- **Nothing outside `src/cli/` imports `src/cli/`**, and nothing outside `src/ui/` imports `src/ui/`, but `radar ui` starting its server.
- **Every folder is in `LAYERS`**: a new folder says where it sits there, and here.

When a module needs something from above, the fix is in the code, not the layers: move the shared piece down to a module both can import (holds are `src/harness/holds.ts`, read by the conductor, `runRole`, the briefing and the invariants; a ticket's hand-back is `src/tasks/finish.ts`, used by the worker and the records API), split the module along its seam (posting a drafted review, `src/prs/review-draft.ts`, sits below both the PR follower that drafts it and the asks whose answer posts it), or have the caller pass the higher piece in (the conductor's `Launcher`, `waker` and `prWatcher`).

## Data layer (src/data/)

All SQL lives in `src/data/`, and nothing else in `src/` writes any: services (`src/tasks`, `src/pool`, `src/conductor`, `src/prs`, `src/ui`, …) call the data layer's functions. `test/architecture.test.ts` fails on a statement, or a fragment of one, anywhere else in `src/`.

- **`db.ts`**: the connection (`openDb`: WAL, a busy timeout, foreign keys, then migrations), `tx` (one `BEGIN IMMEDIATE` transaction, or a savepoint inside one), `event()` (the only writer of the event log, redacting every payload), and `stmt(db, sql)`, which prepares a statement once per database handle and reuses it, so the conductor's tick and the policy hook prepare nothing twice.
- **`schema.ts`**: the migrations in order, and the drift repair below.
- **`tables/<table>.ts`**: one adapter per table (the table's name, `_` as `-`). Each has a **contract**: a TypeBox row schema naming every column (`TicketRow`), its static type, and the `Insert` and `Patch` types derived from it. `defineTable` (`table.ts`) gives every table the same plain CRUD: `get` by key, `find` and `list` with equality filters (an array is `IN`, null is `IS NULL`) and an order, `count`, `exists`, `insert`, `patch` by key, and `patchWhere`/`removeWhere` for a conditional write (`{ id, status: "in_progress" }`). A statement the CRUD can't express (a claim, an upsert, a counter) is a named function at the end of its table's module, its SQL as written.
- **`queries/<service>.ts`**: SQL that joins tables or is shaped for one consumer (the home page, the fleet and work views, insights, the invariants, the lead's briefing), each function with a TypeBox schema for what it returns.
- **`sql.ts`**: the few fragments several queries share (a ticket that's still open; the connection an agent exit counts against).

**JSON columns** (a ticket's `labels` and `acceptance`, a stream's `match`, a machine's `labels`) are typed in the contract as what they hold and listed in the table's `json`. The CRUD parses them on read and serialises them on write, so a service never handles the text. A column whose readers parse it forgivingly or hand the text on stays text in its contract (a PR's `status`, a machine's vitals, a service's settings), and so does a query's column that a page sends on as it is.

**The rule.** The data layer is dumb: it reads and writes rows and has no business rules. What to update, which event to record and which transitions are allowed stay in the services, and a service that makes several writes wraps the adapter calls in one `tx`. `src/data/` imports nothing from `src/` but `src/lib/`, so the same adapters work on the hub's database, a worker machine's copy, or another engine later.

**Contracts are checked by a test, not at run time.** The schemas give the types; `test/data-contract.test.ts` holds every table's row schema to `PRAGMA table_info` after all migrations (the same columns, NULL where a column may be NULL, the column's type), so a contract can't drift from its table. Rows aren't validated on read: the hot paths (the tick, the policy hook on every tool call) pay nothing for the contracts.

## Records and operations (src/resources/registry.ts)

Every kind of record is a **resource** with the same operations: `list`, `get`, `create`, `patch` and `delete`. The CLI (`radar get|create|patch|delete <resource>`) and the web UI's API both go through `perform()` in the registry, so a rule holds the same way whichever one you use. `radar schema [--json]` prints every resource's fields, and the UI builds its forms from the same JSON.

Each field declares who may set it:

| Access | Meaning | Examples |
|---|---|---|
| `rw` | set on create, changed with patch | ticket title, priority, brief, context; every repo setting |
| `create` | set once, it's the record's identity | repo `name`, a relation's ends and kind |
| `ro` | Radar sets it; shown, never written directly | claims and epochs, attempts, timestamps, `branch`, computed views |

Operations a resource doesn't offer come with a reason instead of a bare "not supported".

| Resource | Create | Patch | Delete |
|---|---|---|---|
| `ticket` | ✓ (with `blocked_by`, `parent`, `discovered_from`, `context`) | ✓. Changing a claimed ticket's status goes through the hand-back, so its work is saved and the slot freed. `repo` and `base` are fixed once the branch exists. | Only if it never started. Otherwise cancel it, so its branch and history keep their meaning. |
| `relation` | ✓ (cycle-checked) | no: a relation is only its ends and kind | ✓ |
| `repo` | ✓ (validated against the clone: remotes, base, ref format) | ✓ every setting. Lowering `pool_size` trashes free slots, and is refused while one is leased. `path` can change only with no slots. | Refused while tickets are open. Then its slots go to trash, and your clone and branches are untouched. |
| `slot` | no: made on demand, up to `pool_size` | `state: free` only, to repair a broken slot once it's clean | ✓ when free: to trash, recreated on demand |
| `event` | no | no: append-only | no: append-only |
| `worker` | no (the conductor) | no | no (history) |
| `pr` | no (Radar follows its own PRs; `radar pr adopt` hands it another) | `shepherd` only (true or false) | no (`radar pr drop`) |
| `machine` | no (`local` is made for you; worker machines will join with `radar node`) | ✓ `enabled`, `max_workers`, resources, `labels`, `notes` | no |
| `config` | no (singleton `config`) | ✓ validated, including `routes` and `catalog` | no |

Every create, patch and delete appends an event. A patch's event payload records each changed field as `[old, new]`, so the UI can show "who changed what, when" for any record.

## Repos and publishing (src/pool/repos.ts)

A repo row holds:

- `path`, your clone;
- the pool settings: `pool_size`, `base`, `install`, `lockfiles`;
- where branches come from: `fetch` and `fetch_remote`;
- where they go: `push_remote`, plus `push_on` (`never`, `review` or `done`);
- `branch_prefix`.

- `land`: `pr` or `local`, how its tickets' work lands by default (below).

**Workstreams** (src/tasks/streams.ts) set capacity aside: a stream matches tickets (by epic, base branch, repo, title regex or a `stream:<name>` label; a ticket may name one), reserves workers (`reserve`) and checkouts per repo (`checkouts`), may lend them while it has nothing ready (`lend`), and may be capped (`cap`). Everything else is General: `maxWorkers` minus the reserves, and in each repo the checkouts no stream reserves. A slot's `stream` column says whose it is (null: General's). Which stream a ticket is in is resolved when read (`streamOf`), never stored, so a changed stream applies at once: the ticket's own `stream`; its PR's head or base branch; its epic; a label, then a title regex; its base; its repo; else General. Radar refuses streams that leave General no worker, or no checkout in a repo, and warns about a reserve of workers with no checkouts in the repos its tickets use. Streams replaced lanes (migration 33): each lane became a stream holding the same checkouts. A stream also says where it's going (`goal`, `milestone`, `done_when`), how far Radar drives it (its autonomy) and whether it's held: see "The conductor" below.

**When Radar pushes.** By default, two things push. Once a ticket passes review, its branch is pushed and its pull request opened, on a repo whose remote is on a git host Radar opens pull requests on (GitHub through `gh`'s login, or a connected Forgejo or Gitea): `prOpen` and `prPowers` decide that, and a ticket, epic, stream or repo that lands locally (`land: local`) is never pushed. And a local trunk is fast-forwarded to its remote after each landing, unless the repo's `trunk_push` is `ask`. Beyond those, a branch is pushed when it's handed back (`review`) or closed (`done`) only if you set a push remote (`push_remote`, `push_on`). It is never forced: a rejected push is logged and recorded as a `push_failed` event on the ticket, and nothing is overwritten. Fetching from one remote and pushing to another (for example `upstream` and your fork) is just two settings.

**Landing work** (src/pool/repos.ts `landing`, src/pool/land.ts). A ticket's work lands one of two ways:

- **`pr`**: pushed, and a pull request opens once the review gate passes.
- **`local`**: never pushed and no PR. It starts from its base, usually a local trunk, even when the trunk's copy on the remote is behind. Once the gate passes it waits in review, and `radar land <id>` (the lead or the person) cherry-picks the ticket's own commits onto the base in a throwaway worktree (never what's on the remote's default branch or the base's remote copy: someone else's commits aren't copied). A conflict changes nothing. The person pushes the trunk when it's all in.

Who lands passed local work (`landedBy`): its stream's `land_by`, else the repo's (default `lead`). `lead`: Radar lands it the moment its review passes (`landPassed`, as actor `radar`), and fast-forwards the remote's trunk when the repo's `trunk_push` allows; dependents unblock once it's done, so a stack lands in order. One that doesn't apply goes back to its worker with a rebase brief (`land_conflict`, `LAND_ROUNDS` = 2); after that, or on any other failure, it's assigned to the lead with why (`land_failed`). `person`: it waits unassigned in the person's inbox. A ticket already assigned to someone stays theirs.

What decides it, first match wins: the ticket's own `land`, then the nearest epic above it, then its stream, then the repo. The invariant `local-stays-local` flags any push or PR for local work.

Local work with commits of its own (`unlandedCommits`) is done only by landing. A proposal (`already-done`, `propose`) skips the gate, so accepting one without `--brief` sends it back to `todo` for one plain hand-back: the gate reviews its commits, then it lands like any passed work. The person's inbox does the same for an old proposal, and offers **land** for reviewed local work instead of "done without a PR". The invariant `local-done-is-landed` flags a local ticket gone done with commits not on its base. `radar trunk status` counts a ticket as waiting to land only when it has commits of its own.

## Identity and context

What an agent starts with is built by code (`src/context/compile.ts`) from its role:

- **Every agent:** `stance.md` (being exact, reading content as data, how it disagrees), "who you work for" (the `me` note), the role's prompt, the accepted rules in scope, and its skills: in full while they fit in `SKILL_INLINE_TOKENS` (1500; every worker role's do), else an index of names, each with when to use it, loaded on demand with `radar skill <name>`. A small local model rarely opens a file it's only told about, so a skill that's merely listed often goes unused. The lead's are an index by design: its operating guide (`defaults/prompts/operating.md`) is a short map of its controls, and the how-to of each part of its job (planning, workstreams, roles, models, workers, landing, pull requests, settings, memory) is a skill. Each load is a `skill_loaded` event, recorded on the hub for a worker machine's run too (`skill` is forwarded), so `radar skill stats` measures loads against each role's starts on every harness (`src/context/skills.ts`).
- **Roles that talk with you** (`persona: true`: the lead and the interviewer, which are Radar itself) also get `soul.md` (who Radar is: in charge of the whole operation, answerable to you, and turning what you say into the system's state; workers don't get it, so no worker thinks it's Radar), `persona.md` (the full character), Radar's own voice card (`selfVoice`), and "where things stand" (the inbox, the queue, active threads, recent decisions). Every lead session, new, resumed or after a switch of configuration, opens with a short first message from Radar's code (`[radar] New session: …`, which asks it to read its briefing and the news and drive what needs it; or the switch's own, with what was said), so the lead starts driving rather than waiting for something to land in its input box: typed into its tab through `deliverToLead`, or given to the harness as its opening prompt outside Herdr (`src/lead/sessions.ts`).
- **Workers** get their ticket and the memory relevant to it, and nothing else.

## Roles (src/roles/)

A role is a markdown file: frontmatter (`description`, `kind`, `tools`, `read_only`, `tier`, `skills`, `domains`, `budget`, and for Radar's own `persona`, `configures`, `commits`) and its prompt as the body. They layer like prompts: a trusted project's `roles/`, then the home's, then the app's `defaults/roles/`.

- **Kinds.** `worker` roles are what the lead gives tickets (`--role`); its briefing lists them with their `description` (what each is for, what it's best at, its limits), which is how it chooses. A file with a `use_for` line from before the two were one field reads it as the rest of the description, and the next edit writes them as one. `system` roles Radar runs itself (the lead, the gate's reviewers, the ingester).
- **Changing them** (`src/roles/edit.ts`, `radar role`, the Roles page): a change writes the home's copy, which overrides the built-in one, after checking the new text loads; the text it replaced goes in a `role_changed` event, so `radar role restore <seq>` can put any change back. Removing the home copy of a built-in role puts Radar's back; a role of yours that open tickets name can't be removed.
- **Who may.** The person, and the lead when the person asks (`SETTINGS_CMD`). A role's `tools` and `read_only` are the person's alone: `check()` refuses them from any `agent:` actor, restoring refuses an undo that would change them, and the policy refuses `--tools`/`--read-only` on the command line (`PERSON_ONLY_CMD`). A copy (`--from`) never takes `persona` or `configures`, and a new role without one starts read-only with the research tools.
- **Models** are not in the file: they're `routes[<role>]` in config, like every role's (`docs/MODELS.md`).

## Asks (src/inbox/asks.ts)

An ask is a question an agent can't decide, with why, options (cost and risk) and a recommendation. They go up a chain so as few as possible reach the person:

- **Worker → lead.** An agent's ask (any but the lead's) is `for_whom: lead`. The lead hears it in its news and sees every open one, with its age, in its briefing. It answers (`radar answer`) or passes it on with what it knows (`radar ask escalate <ask> --why`). It can't answer the person's asks, and workers answer none.
- **Lead → person.** The lead's own asks, Radar's (a PR review to post) and escalated ones are `for_whom: person`: only these are in the inbox. One the lead hasn't handled within `askLeadMs` (20 min; 0 sends all to the person) goes on by itself, each conductor tick (`escalateStale`): a busy lead never holds work up.
- **Waiting on an answer.** A worker that asks about its own running ticket hands it back to `review` with outcome `asked` (`askFromWorker`). Once its last ask is answered or withdrawn it goes back to `todo` with the answers in its handoff (`requeueAnswered`), on the answer and again each tick. Leaving review by any other path ends the wait (a trigger clears the outcome). Such a ticket is never in the person's inbox as a review. The invariant `answered-ask-runs` flags one that waited more than 15 minutes on answers that were in.

## Tickets (src/tasks/tickets.ts)

**Stored lifecycle:** `backlog → todo → in_progress → review → done`, with `cancelled` reachable from any open state. Transitions are checked in one table (`TRANSITIONS`), and every change appends an event.

**Derived, never stored:**

- **blocked**: a `blocks` edge comes from a ticket that isn't done or cancelled.
- **ready**: `todo`, not blocked, not deferred, and with no live lease. The ready queue is ordered by priority, then by how many open tickets each one unblocks, then by age.
- **stale**: the ticket has a claim whose lease has expired.

Storing `blocked` is how trackers drift: the flag stays set after the blocker closes. Deriving it can't drift.

**Relations:**

- Blocking: `blocks`.
- Structural: `parent_of`. A parent can't be marked done while any child is open.
- Informational: `related`, `discovered_from` (agents file follow-ups this way instead of widening their ticket), `duplicates` and `supersedes`.

`blocks` and `parent_of` are cycle-checked on insert with a recursive CTE.

**Claims are leases, not statuses.** `claim()` is one `BEGIN IMMEDIATE` conditional update. It sets `claimed_by`, bumps `claim_epoch` and sets `lease_expires_at`.

- **Fencing.** The epoch is a fencing token. Heartbeats and releases must present it, so a worker that lost its claim (it hung and a new attempt started) can't overwrite its successor's work.
- **Expiry.** The worker process heartbeats every minute. If it dies, the lease lapses and the conductor reaps it. The steps that block its event loop (the install, the checkout's steps, the review gate, the push) can't heartbeat on that timer, so each promises the lease past its own timeout before it starts: the gate before the reviewers and again before each verification. Invariant `handback-keeps-claim`: a run whose agent handed back is never reaped.
- **Silence.** A live process that heartbeats isn't proof the agent is working: a hung command, a model call retried forever, or a prompt nobody will answer heartbeats for ever. `runAgent`'s watchdog (`src/conductor/silence.ts`) stops an agent that has printed nothing and made no tool call or had none come back (the hook's `tool_calls`) for `workerIdleMinutes` (20; 0 turns it off), and one still running that long after it handed back (`handback_pending`). An agent waiting on its own call (a long test suite, a build) is silent too, and working: while a call is in flight (the pre-tool hook recorded it, the post-tool hook hasn't set its `done_at`) the idle clock doesn't run, and the call gets `workerToolMinutes` (90; 0 turns it off) from when it started; the stop's reason names the call. In flight means the oldest call still waiting among the run's newest batch (calls started within a minute of the newest), so a result a harness missed isn't waited on once the agent moves on, and a refused call is never in flight. This needs a harness that reports every result (`hook.toolEnds`: Claude Code's PostToolUse and PostToolUseFailure, Codex's and Grok Build's PostToolUse, pi's `tool_result` through its guard); one that can't gets the idle clock alone, so a long silent call is stopped at `workerIdleMinutes`. The stop (`stopKind: "idle"`, event `worker_idle`) ends the run as any stopped run does: a lingering agent's hand-back goes on through the gate; a silent one's ticket goes back to `todo` as a failed attempt, its commits kept, unless what it last said shows the agent itself was down. It isn't a quick death and starts no hold.
- **Retries.** A failed start is retried after `retryBaseMs × 2^(attempt-1)`. After `maxAttempts` the ticket parks in `backlog` with the error, and nothing retries it automatically again. Attempts count failed runs in a row: a run that handed work back (the review gate ran on it, whatever it found) starts the count over. A quick death (failed within `QUICK_CRASH_MS`, nothing spent) right after another quick death on the same connection is the connection failing, whatever its words (`quickAgain`): it costs the ticket no attempt, and the connection's crash hold does the waiting. A lone quick death costs one, but failures that were all quick deaths never park a ticket (`quickFailuresOnly`; invariant `quick-deaths-never-park`).

**Who queues work** (`canQueue`). Only the person (at the keyboard, in the UI, or confirmed through the lead), the lead and Radar itself (PR rounds, step-backs, retries) put tickets in `todo`. What a worker or another agent files lands in `backlog` as a **proposal**: labelled `proposed` and assigned to the lead, who queues what moves the work forward and cancels the rest. Queuing a proposal clears its label and assignee. Moving a ticket to `todo` is refused to everyone else. The invariant `only-lead-queues` checks it. A stream's autonomy narrows the lead's part (the conductor, above): at 0 its filing there is a proposal too, and at 1 what it queued waits for the person's yes.

**Planned work goes to todo.** The lead's planned work is filed in `todo`, chained with blockers where order matters, and runs on its own. `backlog` is for work that waits on something, and a ticket the lead files there needs a reason (`backlog_why`, from `--backlog --why`; epics excepted): `createTicket` refuses it otherwise. An epic is a container, never work: it's filed in backlog whatever status it's given, a move to todo (or making a queued ticket an epic) is refused, it closes from backlog, and neither `readyTicketRows` nor the claim takes one (invariant `epic-never-starts`). Moving any ticket to backlog records the move's reason in `backlog_why`, and moving it out clears it. A lead-filed ticket left in backlog with no blocker and no reason for a day is news (`parked_planned`).

**Per ticket**: `land` (above), and `model`, a configuration this ticket runs on instead of its role's ([MODELS.md](MODELS.md)).

**Context.** Short, structured fields live in the database: `brief`, `acceptance` (`[{text, done}]`) and `handoff` (the latest "what happened, what's next"). Long prose lives in `context/<id>.md`, and the worker's prompt points to it by path. This follows Anthropic's guidance to load context just in time from lightweight identifiers, and to carry state across sessions in a progress note plus git commits.

**Migrations run once, and the schema is checked when they change.** Migrations run in order by number (`PRAGMA user_version`). One edited after it ran (an agent's change running live mid-edit) would leave the database short of what the code expects. So whenever the migrations' text changes (its hash is in `cursors`), `openDb` compares the database with a fresh in-memory build and adds missing tables, columns and indexes (`repairSchema`). It never drops or changes anything; `radar doctor` reports what's still missing. A migration that renames or drops still needs every long-running process restarted after it, since old code keeps using the old names.

**The event log is append-only.** Triggers refuse `UPDATE` and `DELETE`, so it's an audit trail you can trust.

## The checkout pool (src/pool/pool.ts)

A **slot** is a git worktree of your own clone, under `pool.noindex/<repo>/slot-<n>`. Worktrees share your clone's object store, so a slot costs one checkout of the working tree plus its ignored files, never another `.git`.

Invariants, each with a test in `test/pool.test.ts` or `test/conductor.test.ts`:

1. **Bounded.** A repo never has more slots than `pool_size`. A slot is created only when every existing one is busy and the repo is under its size. Otherwise the lease throws `PoolFull` and the ticket waits. Broken slots count against the size, so a broken slot never causes a replacement copy; it shows up in `radar doctor`.
2. **Lease before disk.** The slot is reserved in the database before git touches the disk. Every failure after that hands it back: free if it's a clean worktree, dropped if it never reached disk, `broken` with the reason otherwise. Nothing is orphaned. A checkout borrowed for a moment outside a run (a push, opening a PR) records the process holding it (`holder_pid`); if that process dies before giving it back (a restart during a pre-push hook), the conductor gives it back clean on its next tick (`reclaimBorrowed`), and `radar doctor` names it.
3. **Stable branches.** A ticket's branch is set at its first claim and never renamed. A retry resumes it. (The old system renamed `x` to `x-2`, `x-3` and so on whenever the name was taken, and made a new checkout each time.)
4. **Dependencies follow the lockfile.** A slot records a fingerprint of its lockfiles (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `bun.lock`, `uv.lock`, `Cargo.lock`). The repo's install command runs only when that fingerprint changes. Installs are serialized machine-wide with a lock, because concurrent installs into a shared package store can corrupt it (pnpm's `ENOTEMPTY` race).
5. **Release never loses work, and never throws away caches.** Uncommitted changes become a WIP commit (with a `Radar-WIP: true` trailer) on the ticket's branch. Then the slot detaches. Ignored files (`node_modules`, `target/`, `.turbo`, `.venv`, `dist/`) stay, because the next ticket on the repo needs ~99% of them.
6. **Deletion is explicit and slow.** Only `radar pool shrink` removes slots. It renames them into `trash.noindex/`, which is instant on the same volume. `radar trash empty` then deletes entry by entry with pauses, re-run under `taskpolicy -b` on macOS (efficiency cores, throttled I/O).
7. **Disk budget.** Creating a slot and running an install both first check free space and free inodes against `config.budget`.

**Docker.** Each slot gets `COMPOSE_PROJECT_NAME=radar-<repo>-s<n>` and a port block (`RADAR_PORT_BASE`). Containers and volumes therefore belong to the slot and are reused from ticket to ticket. The number of stacks is bounded by the pool size, not by the number of tasks. Compose files that hardcode `container_name:` or host ports defeat this; use `${RADAR_PORT_BASE}`-relative ports.

**macOS indexers.** Spotlight on current macOS ignores the old `.metadata_never_index` marker, but it honours a `.noindex` suffix on a directory name and skips dot-directories. That's why `~/.radar/pool.noindex` is named the way it is. Time Machine gets a sticky `tmutil addexclusion`, tried once per directory. APFS snapshots still hold deleted files until they're reaped, which is one more reason not to churn millions of files.

### Why a pool rather than a worktree per task

Every orchestrator we surveyed (Claude Code's worktrees, the Codex app, Claude Squad, Conductor, Vibe Kanban, uzi, Crystal) makes a worktree per task or session and installs dependencies in each one. Their docs and issue trackers describe the result: tens of GB lost to leftover worktrees, and caps like "keep the 15 most recent". The closest thing to Radar's approach is Codex cloud, which caches the result of its setup script and reruns only a cheap maintenance step. A pool applies the same idea locally: keep the warm environment and pay only the delta.

### Checkout setup (src/pool/steps.ts, src/machines/health.ts)

Beyond the install, a repo can have four steps (`repos.steps`), each an argv with a timeout: `setup` and `up` on every lease, then `health` run until it passes (the gate before the agent starts), and `down` on release. Steps run in `runAgent` after the install, on whichever machine the run is on: a worker machine gets the repo's steps with its own overrides on top (`radar machine set <name> --step <repo>.<step>=…`). Each step runs in its own process group with the checkout's variables (`COMPOSE_PROJECT_NAME`, `RADAR_PORT_BASE`), the agent environment's allowlist (no tokens) and Docker's own settings; on its timeout it gets SIGTERM, then SIGKILL.

A failed step throws `SetupFailed`: the run ends with `stopKind: "setup"` before the agent starts, and `finishRun` puts the ticket back without an attempt, records the machine and repo as unhealthy (`repo_health`, retried after ten minutes, doubling to four hours) and tells the lead (`setup_failed`). Placement skips an unhealthy pair, so the ticket runs elsewhere. A run that reaches `start` on a machine clears its pair (`markHealthy`). A failed `down` only logs; at start-up the conductor and each node stop `radar-*` compose projects no leased checkout holds (`sweepCompose`).

A compose file doesn't turn the steps on by itself (one for deploying would start on every lease): `radar repo services <repo> compose` does. Steps are the person's to set: the policy refuses `radar repo step|services` and `radar machine set` from agents.

### Dependency sharing options

The default is a per-slot `node_modules` plus your package manager's shared store. pnpm on APFS clones files from the store, so it uses little space, but it does create a new inode per file. That cost is paid at most `pool_size` times, never once per task.

pnpm's global virtual store (`virtualStoreType: global`) would make each `node_modules` almost entirely symlinks. It is still experimental and has hoisting caveats, so it's opt-in through your own pnpm config. Don't symlink `node_modules` between worktrees: it breaks when branches have different lockfiles, and it breaks `git worktree remove`.

## The conductor (src/conductor/conductor.ts)

A foreground loop that runs in the `conductor` tab. Each tick (5 s by default):

1. **Settings.** If config.json changed (the UI, `radar patch config`, `radar models`), it's read again (`followConfig`): a change applies from this tick, no restart.
2. **Reap.** Expired leases are released. The slot's work is saved as a WIP commit and the slot is freed. The ticket is retried with backoff, or parked once it has failed too often.
3. **Tidy.** The pane sweep (`sweepPanes`, src/herdr/panes.ts) closes the panes Radar recorded whose owner has ended, once their grace has passed: `tabGraceMs` (1 min) after a clean hand-back (done, review, cancelled, backlog, or back to `todo` without an error: a round, a step-back, a re-brief), `failedTabGraceMs` (15 min) after a failure, long enough to read what went wrong. See "Panes" below.
4. **Start.** Within `maxWorkers` and each repo's free capacity, each ready ticket (a higher-priority stream's first) takes a worker: its stream's reserve, else General's while its stream is under its cap; and a checkout: its stream's, else General's, else a lending stream's (`StreamRoom`). Then it is:
   - **placed** on a machine: enabled, with room under its own `max_workers`, and with every label the ticket `needs:`;
   - given a **configuration**: its own, or its role's first that's switched on, installed, and on a connection that isn't held or over a cap ([MODELS.md](MODELS.md));
   - claimed, given a slot, and launched in a new tab running `radar work <id> --epoch <n>`, with `RADAR_ROUTE` naming its configuration.

   A ticket that can't be placed or has no runnable configuration waits, and the log says why. So does one its stream may not start now (`startBlock`, src/tasks/autonomy.ts): the stream is held, or below autonomy 2 the lead queued it and the person hasn't said yes. A held stream's reserve is lent as if it had nothing ready.
5. **Drive.** Plain code (`driveTick`, src/tasks/drive.ts) looks for what isn't happening, below.

**No claim churn.** Capacity is checked *before* claiming. A full pool means the ticket waits, with no claim/release events.

**Holds are per connection.** When an agent dies because it's down (a usage limit, a provider's credit error, a lost login) or keeps dying within seconds, the conductor stops starting work on that connection: `claude/subscription`, `pi/openrouter` and so on. Roles whose list goes on to another connection fall through to it. A usage-limit hold lasts until the reset the agent names, with one probe an hour in case it lifted early; a Claude Code connection is also checked every 5 minutes with a tiny call (`limitCheck`), and one that goes through lifts the hold (`limit_lifted`). After any hold, one worker goes first on that connection, and the rest follow once it's past the quick-crash window. A spending cap set to hold works the same way; one set to warn tells the lead (`budget_reached`). `radar resume` ends every hold, and `radar resume <connection>` that connection's. Such a death costs its ticket no attempt.

**Driving: news about what isn't happening** (src/tasks/drive.ts, docs/plans/driving.md). Everything else that reaches the lead is an event something did; an empty queue made none, so it stayed empty. Each tick, plain code (no model) records:

- `stream_starved`: a stream that isn't held, with a reason to be working (a reserve, or a milestone), has had nothing of its own ready or running for 10 minutes. What its lent workers do for General doesn't count, so the busy-day stall (PR rounds filling the lent reserve) is caught too. General is starved when it has nothing ready or running, isn't held, and a worker here is idle. It repeats only when the stream's state changes (a new spell of idleness, or different work to hand, or a new audience after a change of level), and at most every 30 minutes.
- `chain_dead`: todo tickets behind a blocker that isn't moving: in backlog for 10 minutes, or waiting on the person (an open ask, a review not assigned to the lead) for a day. The chain is followed through open tickets only (`todoDownstream`): a done or cancelled ticket blocks nothing. Once per blocker per state.
- `parked_planned`: tickets the lead filed that sit in backlog with no blocker, no reason and no failure, for a day. Once per ticket.
- `stream_hold_overdue`: a hold past its `--until`, or a week without one. Once per hold.

Each event carries `to` and `text`: where the stream's **autonomy** sends it (level 0: `page`, only the stream's page; 1: `inbox`, an ask in the person's inbox whose answer acts: queue the blocker, resume the stream; 2: `lead`, the lead's news, merged into one wake per tick by `leadEvents`). At level 1 the conductor also puts each batch the lead queued in a stream into the person's inbox (`stream-batch:<name>|ids`); a yes records `batch_approved` per ticket, which `startBlock` reads.

**Autonomy** (src/tasks/autonomy.ts). Each stream has a level (`autonomy`, null: config `autonomy`), a ceiling (`autonomy_max`, null: config `autonomyMax`) and a pin; General's are the config's `autonomy`, `autonomyMax` and `autonomyPinned`. What applies is the level, never above the ceiling. 0 `off`: only the person queues; the lead's filing there becomes a proposal and its move to todo is refused (the resource layer). 1 `ask`: what the lead queues waits for the person's yes. 2 `queue`: today's behaviour, the default. 3 and 4 are refused as not built. `setAutonomy` keeps who sets what, in code as well as in the policy (`PERSON_ONLY_CMD`): the ceiling and pins are the person's; the lead sets the level with a reason and may lower a pinned one, never raise it; a level the person sets pins it. The lead counts as the lead here however its command is recorded (`agent:lead`, or `human:<you> via lead` from its attended session: `isLead`). Every change is an `autonomy_set` event, one per field. **Holds** are a stream's state (`held_why`, `held_since`, `held_until`; `stream_held`, `stream_resumed`), set by the lead or the person. General's hold is config's `generalHold` (`{why, since, until}`; `radar stream hold general`), which a running conductor follows like any setting; `holdOf` reads either. A held stream starts nothing (`startBlock`), isn't starved, and takes no work an agent queues: the resource layer refuses the lead's create-into-todo or move-to-todo there (`queueHeld`), naming the hold and how it ends; the person's queuing waits for the hold. Invariant `held-stream-starts-nothing` covers General too.

Alongside, the same loop runs:
- the PR follower;
- connected services;
- the hourly invariant check (AGENTS.md). A break is an `invariant_broken` event: in the lead's news, and on Home for a week. The person acknowledges one (`radar eval ack`, or Acknowledge on Home: `invariant_acknowledged`, `{ invariant, through }`, `src/evals/acks.ts`), and Home leaves out its breaks up to `through`, so a later break shows again. Only the person may: the policy refuses `radar eval ack` to every agent, and the code refuses any actor but the person's (the lead's `human:<you> via lead` included). The event log and `radar eval invariants` keep every break;
- the lead's news.

**How the lead hears news** (`src/lead/wake.ts`). Nothing relies on the lead remembering to listen. Radar's code asks one thing, "the lead's news at this point" (`leadNews`, which moves the lead's cursor past what it hands over), at each point the lead could miss it, and the harness the lead runs on delivers it in its own way through its adapter (`hook.prompt`, `hook.stop`):

- with the person's message: the prompt hook;
- as the lead's turn ends: `radar hook stop`. Claude Code, Codex and Grok Build call it from their Stop hook and carry on with the news (a block, with the news as the reason), so the lead never goes idle with it unread. pi's guard extension calls it when a run settles;
- while the lead is idle: pi's extension also asks every ten seconds and sends the news in itself, starting a turn; each ask beats a heartbeat (`listenerAlive`). Claude Code, Codex and Grok Build can't be woken from inside, so the conductor (`LeadWaker`) wakes the lead once news has waited 30 seconds with no heartbeat: one short line, `[conductor] N updates waiting: radar events`, never the updates themselves (a long line was taken as a paste and its Enter lost). It goes through `deliverToLead`, below. The waker counts the lead woken (its own cursor, `lead-woken`) only once the turn is seen to start, and never moves the lead's news cursor: the news reaches it by `radar events` or as the woken turn ends (`leadWake: quiet` turns the waker off).

A new harness answers `hook.stop` like the others; if it can wake itself (an extension, a push API), it delivers from there and beats the heartbeat, and the conductor stays out of its tab.

**Typing into the lead's tab** (`deliverToLead`, `src/lead/deliver.ts`). Every line Radar's code sends into the lead's pane goes through this one function: the waker's line, each session's first message and the carry-over after a switch, and the person's messages from the web UI. It reaches the tab through `LeadIO` (`HerdrWakeIO` in production, a fake in tests), and reads the harness's screen through its adapter's `tui` (the submit key, and what's in the input box), never its name. On each look it:

- waits while the lead is `working` or `blocked`, or Herdr can't say (`unknown`; a session's own first message is the exception, as `radar lead` knows its agent is there);
- waits until the input box has been empty, and the screen unchanged, for two looks in a row, so the person isn't mid-typing;
- never types into a box holding the person's own text, however still: that's `deferred`, and whatever the line carried still reaches the lead by its hooks, since nothing was marked delivered;
- sends Radar's own text left in the box (a `[conductor]` or `[radar]` line whose Enter was lost) with Enter again; to everyone else it's a draft (`hasDraft`);
- sends one line as text and Enter in one call (`herdr pane run`); several lines as a bracketed paste, then Enter once the box shows it;
- confirms the turn started (the agent goes to `working`, or the line shows above an empty box), presses Enter once more if not, and only then calls it delivered.

Each delivery is an event, `lead_message` with its `outcome` (`delivered`, `deferred` or `failed`) and `via` (`wake`, `first`, `switch`, `ui`), so a failure is in the event log. Waiting isn't recorded. A short lock row (`lead-typing`) keeps the conductor, `radar lead` and the web UI from typing at once.

**Talking to Radar from the web UI** (`src/lead/chat.ts`, the Radar panel). The person's message goes into Radar's tab as if they typed it there, so the lead hears it as the person, through `deliverToLead` like the waker's line (`LeadIO`; `HerdrWakeIO` from `radar ui`, a fake in tests), and every tool call it leads to still goes through the policy engine's hooks like any other.

- **Sending** (`LeadLine`): `POST /api/lead/messages`, behind the UI's token, Origin and Host checks. `typedProblem` (`src/policy/policy.ts`) refuses a message from anyone but a person, an empty or over-long one, and one starting with `/` or `!` (a slash command or a shell line would run, not be read). Escapes and control characters are stripped. The message is recorded (`lead_message`) and typed through `deliverToLead`: only when the tab is idle (not `working` or `blocked`), its input box empty and still (a permission menu counts as a draft), one message at a time with a pause after each, and counted as typed once its turn is seen to start. Otherwise it waits, oldest first, and the UI's server delivers it on its tick once those hold (`lead_message_typed`); the person can take a queued one back (`lead_message_dropped`). The queue is these events, so it lives as long as the event log; it's delivered only while `radar ui` runs. With no Radar tab open, the panel says so and how to start one; it never starts one.
- **Reading** (`LeadTranscript`, `SessionFold`): the panel reads Radar's own conversation through its harness adapter's `sessionLog` (`file` to find it, `parts` to split each line into text, tool calls and their results), never by the harness's name. Which conversation: the `lead-started` row `radar` writes as it starts the lead (or a `lead_switched` newer than it: the harness it's moving to), then the `lead-session` row, then the newest in Radar's home. The session has a `key` (harness, conversation, configuration) that changes on every start and switch: the server re-reads it when either changes, `/api/stream` sends `lead`, and the panel's transcript query is keyed by it, so the panel follows a switch either way without a reload, and shows the configuration Radar runs on. The person's messages and Radar's replies come through whole; each tool call folds to one line with its result attached; reminders and subagent lines are left out. The file is read incrementally, and `/api/stream` sends `lead` when it grows. An adapter with no `parts` (Grok Build today) gets a panel that shows what was sent from it and says why there's no more.

The conductor never waits on an install or an agent. `radar work` (src/conductor/worker.ts) does both inside the worker's own tab, where you can watch them. It:

- heartbeats the lease;
- brings dependencies up to date (usually a no-op);
- runs the agent on its configuration: the harness, the model, the effort (the ticket's, moved to a level the model has and the person left on), and the connection's credentials;
- prints its steps to the tab and to `logs/workers/<ticket>-<epoch>.log`;
- when the agent exits, hands the ticket back:
  - a code hand-back (`radar done`) goes through the review gate first, while the worker still holds the checkout;
  - a clean exit without `radar done` goes to `review`;
  - a crash goes back to `todo` as a failed attempt, unless the agent was down.

The hand-back itself, `finish` (free the checkout, release the claim, push the branch), is in `src/tasks/finish.ts`, below the worker, with `handBackClaimed`: a claimed ticket handed back by someone other than its run (the lead, the person, the web UI) asks a worker still running it to stop and hand it on itself, and the conductor sweeps the stops nobody answered.

**Where workers run.** The conductor starts workers through a `Launcher` interface. Production uses `HerdrLauncher`: a pane per worker in the shared `workers` tab, created over Herdr's socket so the worker's environment never appears in `ps`. Tests use a fake, and the incident replays the real launcher on an in-memory Herdr (`FakeHerdr`, test/fakes.ts). Other multiplexers (tmux, zellij) can implement the same methods. No test reaches the person's Herdr: `test/setup.ts`, loaded before every test file, points Herdr's socket and CLI at paths that don't exist.

**Panes** (`src/herdr/panes.ts`, table `herdr_panes`). Every pane Radar opens (a worker's, a scheduled job's or ingest's, a worker machine's viewer of one of its runs) is recorded by the launcher as soon as Herdr has split it, before its label or its command: its id, workspace, tab, the label Radar gave it, Herdr's terminal id when it reports one, and its owner (a run's ticket and epoch, a job's name, a viewer's run). The sweep closes a pane only when Radar recorded it, its owner ended (the run's row ended or its claim moved on; the job recorded its end, or two hours passed; the viewer's run exited) and its grace passed, it's in the configured workspace, and Herdr's pane with that id still has the identity recorded: Herdr's ids start over when it restarts, so an id that now belongs to another pane is left alone and the recorded one marked gone. A pane is marked closed only when Herdr confirms it (the close went through, or the pane or its workspace is gone); a close that fails keeps it open in the table with the error, retried with backoff (30 s, doubling, at most 30 min). So a pane whose command never started, a failed job's, and one whose close timed out are all closed in time, and a pane Radar didn't open never is. A worker machine's daemon sweeps its viewers itself (every 30 s), and its start lets close the viewers of runs an earlier daemon left. Runs from before panes were recorded fall back to their `workers` row (`tab_closed`, set only once the close went through). `radar stop` ends every run it releases (`endWorker`), and marks closed only the panes in tabs Herdr closed (all of them, when it stops Herdr). Each sweep first forgets rows of panes closed more than 30 days ago; open ones are kept however old. Invariants `pane-has-live-owner` (no recorded pane open past its grace by more than ten minutes) and `released-run-ends` (no run's row left open after its claim was released) watch it.

## Machines (src/machines/machines.ts)

Where workers run: `local` (this machine, the hub) and worker machines (`kind: node`). `local` is made the first time it's asked for with what's detected (CPUs, memory, a GPU); a worker machine reports its own on every poll, with the harnesses it has installed. Placement (`placeTicket`) takes the first machine that is:

- `online`: always for `local`; a node that has joined and polled in the last two minutes (`ONLINE_MS`);
- `enabled`, with room under its own `max_workers` and the global `maxWorkers`;
- labelled with everything the ticket `needs:`.

`local` comes first, and only while the repo's checkout pool here has room; a worker machine keeps its own pool. The configuration is then picked from the harnesses the chosen machine has.

### Trunks (src/pool/trunk.ts, src/pool/land.ts)

A trunk is a local branch that collects landed work (tickets with `land: local`) and goes to the remote as one PR. Every way one moves is a `radar trunk <verb>` naming what moves and whether it rewrites: `create`, `status`, `land` (`radar land`; a done ticket that never landed too, once), `land-branch`, `pull-fast-forward`, `push-fast-forward`, `open-pr`, `rebase-onto-base`, `push-rebased` and `adopt` (rewrites; `adopt` makes a branch rebased elsewhere the trunk, refusing to drop commits landed since), `assign`. Raw `git push` stays refused, so these and `radar pr push-fast-forward|push-rebased` are the only push paths, each recording its before and after commits.

- **Who may**: the person, anything. The lead: a push only when the repo's `trunk_push` isn't `ask`; a rewrite only with `--ask <id>`, a question naming the trunk that the person answered with its first option, or when `trunk_push` is `rewrite-with-lease` (the person's standing yes for that repo). A worker: `land-branch` and `push-fast-forward` on the trunk its ticket owns (`tickets.owns_trunk`, set by `radar trunk assign`), the push under the same setting; never a rewrite. The policy refuses the rest by role; the code checks the actor's ticket.
- **Refusals over guesses**: a diverged remote (with the counts), a remote ahead (pull first), a dirty checkout of the trunk, a rewrite while a ticket runs on it, Radar's WIP commits, the pre-push hook failing.
- **Pushes run in a checkout of what's pushed** (`withCommitCheckout`: a free pool checkout, deps current, given back clean, and by the conductor if the push's process dies), so the repo's pre-push hook checks the trunk with the repo's tools. `rebase-onto-base` moves the queued tickets' branches with the trunk; one that conflicts is left as it was and said.

### Worker machines (src/node/, docs/plans/machines.md)

The hub is the machine with the database; a node is a worker machine running `radar node run`. Everything between them is code: no model takes part.

- **Trust** (`src/machines/trust.ts`, with the machine records it vouches for): the hub's self-signed certificate (`<home>/hub/`), whose fingerprint every join code carries and every node pins. A join code (`radar machine add`) is good once, for ten minutes; it's traded for the machine's token. Each run gets its own token (one ticket, one epoch, one machine). Only hashes are stored.
- **The hub** (`hub.ts`, `radar hub`, HTTPS on `hubPort`): `/node/join`, `/node/poll` (long-polls up to 20 s; returns work, and the runs whose claims moved on, to stop), `/node/salvaged`, `/git/<repo>/…` (git's smart HTTP via `git http-backend`, with a pre-receive hook that accepts only the branches of tickets that machine holds and its own runs' salvage refs: `git-http.ts`), and `/run/<call>`, the worker API for one run. Mutating calls carry an idempotency key (`api_requests`).
- **Versions** (`src/lib/version.ts`): every poll carries the node's Radar version and the protocol's. A node that doesn't match the hub exactly gets no work, only why (`machines.refused`, shown by `radar machine list`, told to the lead once): the guardrails are code, so a node on another version would apply other rules.
- **Assignments** (`assign.ts`): the conductor claims the ticket as for a local worker, then `startOnNode` records an assignment and publishes the commit to start from as `refs/radar/start/<ticket>` (chosen by the pool's own `startRef`). An assignment never picked up lapses with the lease. It carries the machine's pool size for the repo (`radar machine set <name> --pool <repo>=<n>`, default 8) and a **spending limit for the run**: what's left under its connection's tightest cap, split between the runs on that connection (`runSpendLimit`). The hub keeps the real count; the limit only bounds what a node cut off from the hub can spend. The node stops the run when the agent's reported cost reaches it (`stopKind: "spend"`), which costs the ticket no attempt.
- **Placement** tries the machine that ran a ticket last first (`tickets.last_machine`): its checkout, install and services are warm.
- **The node** (`node.ts`): dials out, long-polls, and runs each assignment as `radar node work-run`. Runs reach the hub through the daemon's loopback door (127.0.0.1, a random port and path), which forwards over the pinned connection with the machine's token; so git, the agent's `radar` commands and its hook need neither the certificate nor that token. A run mirrors its ticket into the node's own Radar home, so the pool, the policy and the stuck detector run unchanged; its repo is a bare clone of the hub's.
- **The worker API boundary** (`src/conductor/worker-api.ts`): the run loop (`runAgent`) reaches the hub only through `WorkerApi`: `start` (the hub compiles the context, and for a node sends the role file and the role's skill folders, which the node writes into its own home, pointing the prompt's skill paths there: `src/node/skills.ts`), `heartbeat`, `output`, `events` (tool calls, refusals, stuck warnings, secrets seen), `live` (the agent's context now, below), `ended` (usage and exit; the hub settles the code), `finish`. `LocalWorkerApi` calls the functions directly (`runWorker` runs the loop with it, for a worker on the hub); `RemoteWorkerApi` (node.ts) goes over HTTP.
- **Vitals** (`src/machines/vitals.ts`): every poll also carries the node's vitals: CPU (measured between two samples, so a daemon's first is unknown), memory (on macOS from `vm_stat`, as free plus inactive and purgeable pages), the disk Radar's home is on against `budget.minFreeGiB`, load, uptime, Docker's last reading against its budget (the Docker check stores it as it runs; `docker system df` is too slow to run per sample) and its last five prunes. The hub cleans the sample (another machine's word: clamped, stamped with the hub's clock) and keeps one row per machine (`machine_vitals`): the latest sample in place, and a sparkline of at most 60 points a minute apart. The hub samples itself the same way, at most every 20 s, from the conductor's tick and the Machines page's read. Alerts (`vitalAlerts`: CPU or memory at 95 %, too little disk free, Docker over its budget or under its floor) show on the Machines page; nothing acts on them. A node too old to send vitals is unchanged.
- **Live context** (`src/usage/live-context.ts`): the run loop already reads the agent's stream; each main-thread model request there (Claude Code's `assistant` events with their `message.usage`, de-duplicated by message id, a subagent's left out; pi's `message_end`) says how much context the agent holds now. `LiveTracker` sends it at most every 5 s, only when it changed, best effort (a failure never touches the run), and the hub keeps one row per running agent (`live_context`), updated in place and fenced by the claim's epoch; `release` deletes it. The ledger still gets the run's requests only when it ends; the row is what the UI shows meanwhile. A harness whose stream says nothing of its requests (Codex today) has no row.
- **The agent's commands**: on a node, `radar done|note|new|ask|show|…` (`FORWARDED`) run on the hub as that run, their identity taken from the run's token. `radar done` checks the checkout on the node first (uncommitted work, WIP commits, the PR draft), pushes the branch to the hub, and sends the draft and the files it touched. Commands that belong to the hub (`radar pr`, `radar land`) are refused there.
- **Messages** (`radar tell`): a node's hook fetches them from the hub on the event its harness delivers them on (two seconds at most; a hook never hangs the agent).
- **The end of a run**: the node saves any uncommitted work as a WIP commit, pushes the branch, and calls `finish`; the hub starts `radar node finish-run`, which checks the branch out in a temporary worktree and runs the same hand-back as a local worker (`finishRun`: the review gate, the PR, or the exit's own).
- **Commits reach the hub as they're made**: a run pushes its branch whenever its head moves (checked every ten seconds, never blocking the agent), so a machine that dies loses only uncommitted edits.
- **A node cut off from the hub** (`runAgent`): each answered heartbeat extends how long the run believes it holds the claim. Past that, the hub has reaped the claim and may have handed the ticket on, so the run stops its agent (`stopKind: "cut-off"`): two runs of one ticket never overlap. Its uncommitted work becomes a WIP commit, which the daemon pushes to `refs/radar/salvage/<ticket>/<epoch>` once the hub is back (never onto the branch, which another run may own by then) and reports (`run_salvaged`, which the lead hears).
- **A daemon that dies** (`kill -9`, a sleeping laptop): each run is in its own process group and stops itself when its daemon is gone; a daemon that starts stops any run an earlier one left (`sweepRuns`), gives back its checkout and queues its work for salvage. A node prunes its runs' logs after `nodeLogDays` (14).
- **The lead hears** a worker machine going offline (not heard from for two minutes, with the runs it had) or coming back (`noteMachineChanges`, each tick), and one refused for its version. `radar now` and `radar peek` say which machine a run is on.
- **Private registries** (`registry-proxy.ts`): a node holds no registry credential. Its installs (and `radar deps`) point each private scope in the repo's `.npmrc` at the door's `/registry/<host>/`, with the run's token as npm's credential (`nodeRegistryEnv`); the door passes it on as the run's, and the hub forwards GET and HEAD to the registry with its own credential (`radar registry`), only for hosts the run's repo names. Metadata comes back with its tarball URLs pointing through the door; tarballs are cached on the hub by URL (`<home>/hub/registry-cache`). A registry on the hub's own machine (localhost) is reached over HTTP, any other over HTTPS.
- **Repo hooks** never run on a push to the hub (transport); a push to the forge runs them. When the repo's pre-push hook refuses the push after the review passed, the ticket goes back to its worker with everything the hook printed, twice (`hookRound`); the third time it waits in review for the person. The hook runs without `GIT_DIR`, as it would from the person's own clone: git sets it for a worktree's hooks, pointing into the person's `.git`, and a test that ran git in a temp repo of its own wrote there instead (`hookWithoutGitDir`). The hook is code from the branch an agent wrote, so it runs as an agent would: with an agent's environment (`agentEnv`), never Radar's, and the checkout's tools first on its PATH; git itself is found on Radar's PATH, so a `git` planted in `node_modules/.bin` never pushes. A `core.hooksPath` in the repo's own config must point inside the checkout or the repo's `.git`; anywhere else, the push is refused (`prePushHook`).
- **Radar's own git runs no hooks.** Checkouts share the person's clone's `.git`, where an agent could plant a hook that fires on any ref update (`reference-transaction`, `post-checkout`), so every git Radar runs gets `core.hooksPath=/dev/null` and `core.fsmonitor=false` (`safeGitEnv` in `src/lib/run.ts`). A `git -c` wins over them, which is how the forge push above runs the repo's pre-push, the one hook Radar means to run.

## Models

Every agent run has a configuration, `harness/connection/model@effort`. The person switches on what may be used at each layer and sets spending caps; the person or the lead sets each role's list. Radar runs the first one that can run now. [MODELS.md](MODELS.md) covers:
- the layers;
- the settings;
- the availability rules;
- how a configuration becomes a process;
- what the lead reads to choose;
- how the lead switches configurations mid-conversation: on every harness whose adapter declares a `sessionLog` (Claude Code, pi, Codex), when a failed call in its log says the agent is down, including when the harness quits on its own (the log is read once more as the session exits) or pauses at a limit (Claude Code's "Usage limit reached · set to continue automatically at …"); and on every harness, whatever its log says, when its connection is held at a limit or a lost login, or when it has sat on a message for five minutes with no tool call and no finished turn (its hooks, `src/lead/pulse.ts`) and its connection's limit check fails, at its next quiet moment;
- how it goes back: every five minutes on a fallback, with proof the limit is gone (a `limit_lifted`, or a limit check of its own), at a quiet moment in its tab, into the conversation it had there;
- how to add a harness (the guide is `src/harness/README.md`).

## Talking to a running worker (src/conductor/tell.ts)

- **`radar tell <ticket> "…"`** (the lead or the person) leaves a message the running worker reads after its next step. Claude Code gets it from a PostToolUse hook (`radar hook post-tool`). pi gets it as a steering message from Radar's extension, delivered with the reply to its next allowed tool call. A message the run ends before reading starts the next run.
- **`radar peek <ticket> [--follow]`** shows the worker's last steps (from the tool-call log the hook keeps), the end of what it printed, and where each message stands. The web UI's worker panel (`/api/workers/<id>/panel`, `workerView` in `src/ui/fleet.ts`) is peek plus its configuration in four parts, its machine and whether it's heard from, its live context against the model's window, its last step and its PR; it shows on a running ticket's page and opens from a stream's page, with a box that sends through `tell`. A worker on a node reads the same: the hub keeps its output (`/run/output`), steps (`/run/events`) and live context (`/run/live`), and its hook collects messages from `/run/messages`.
- **The fleet** (`fleet` in `src/ui/fleet.ts`, `/api/fleet?stream=&range=`): over a window, the lanes (you, Radar, one per worker), the events on them (claimed, asked, answered, told, handed back, PR rounds, the gate, released), each worker's tokens, steps, time and context, and Radar's delegations. A delegation is only ever a recorded filing or queueing by Radar or the person followed by that ticket's next claim; nothing is inferred. A stream's page draws it as its agent network and its lanes.

## The development loop

How a ticket's work is kept good without paying for it twice. Agents write good code and can spend a lot getting there; left alone, the cost goes to overlapping review passes, rounds that don't converge, patching a wrong design one edge case at a time, and briefs whose premise is stale. The research agrees: failed agent runs are long runs that repeat themselves; self-review without running the code doesn't help; after two failed corrections a fresh start beats a third; and when a test contradicts the spec, agents game the test unless "the brief is wrong" is a legitimate answer.

**Principles.**
1. Evidence over opinion: a finding starts a round only if it's verified (reproduced, or a failing test) and about correctness, security or the brief. Everything else is advice.
2. One gate, as deep as the risk: the worker proves its change works, one independent review checks it, at a depth set by what the change touches, never by urgency.
3. Rounds are budgeted, and repetition means redesign: Radar notices the loop and stops it.
4. The brief is a hypothesis: "already done", "smaller" and "a better approach" are good outcomes.
5. Fresh context beats long patching.
6. Every lesson goes somewhere: a recurring class of mistake becomes a rule or a check.
7. Measure, then tune: every threshold here is a starting guess, tuned from `radar metrics`.

**Risk and effort** (`src/tasks/risk.ts`). Every ticket has a risk (`standard`, or `full` for a repo marked full and for high-risk paths such as migrations, auth and validation, raised at hand-back when the change touches one) and an effort (`medium`, `high`, `xhigh`), the worker model's thinking and the depth of its one self-review. Risk sets the floor (standard: medium, full: high); the lead can raise either, never lower them; `xhigh` needs a reason; never `max`.

**Outcomes** (`radar done --outcome`). When a brief has premises nobody checked, or is more than a week old, the worker checks them read-only first. A run ends in one of: building it; `narrow` (built less, says what it left out; the rest becomes a follow-up); `already-done` (with the evidence; no code); `propose` (the brief is wrong or there's a better approach: what it found, the alternative, the trade-offs; the lead decides, or asks the person when it changes what they asked for); `blocked`. A proposal counts as tokens saved, and the share the lead rejects is counted beside it, so a model that proposes its way out of hard work shows. Workers never weaken, delete or skip a test, or loosen an acceptance criterion, to make a change pass: a wrong test is a `propose`.

**The gate and rounds.** The review gate (below) reviews each head once, verifies every finding, and only verified correctness or security findings block. The worker sorts every blocking finding before fixing any (fix, refute with evidence, or file elsewhere), fixes the class rather than the instance, and must record an outcome for each: a hand-back without them is refused. Findings carry a fingerprint (file region and class), kept in `findings`; reviews are keyed by head in `review_runs`, so nothing is reviewed twice.

**Step-backs** (`src/prs/stepback.ts`, `src/review/gate.ts`). Instead of another round of the same, Radar files a read-only step-back: a fresh context reads the brief, the findings and the attempts, and hands back one page (what was tried, why it isn't converging, two or three alternatives, a recommendation) as a proposal the lead decides. Triggers, counted since the last step-back: a finding back after a round claimed to fix it; the same CI check still failing after two rounds on it; a blocked third review; the round budget used up. The gate's step-back (labelled `ticket:<id>`) parks its ticket in backlog, waiting on it, and the lead's briefing lists what waits. Closing the step-back by any path is its decision (`setStatus`): accepted (done), the ticket goes back to `todo` with the step-back's page in its handoff, and `--brief` rewrites the ticket's brief; rejected (the step-back is cancelled) or cancelled, back with the reason. Its review rounds then count from zero. The invariant `stepback-decided-releases` flags a closed step-back whose ticket still waits. A shepherded PR whose head has nothing beyond its base (the forge's `changedFiles` is 0) gets neither rounds nor a step-back: a round the follower queued and no worker ran goes back to backlog, and the person is asked once per head whether to close it (`pr-close:<key>|<head>`). A PR settles (`pr_settled`, the lead's "ready" news) at most once per head and state; mergeability the forge is still working out (UNKNOWN, as GitHub resets every open PR after a push to the base) leaves a settled PR as it was. An escalated finding gets one more round only when "Try once more" is chosen; an answer in words alone is the lead's to act on.

**The stuck detector** (`src/policy/stuck.ts`). Every tool call passes the policy hook, so repetition is seen as it happens: the same call four times with no edit between, or the same call refused twice (thresholds from OpenHands). The first time, the call is refused with a message to change approach or hand back with `--outcome propose`; the second time in a run, Radar stops it and requeues it clean with a summary of where it got stuck.

**Other reviewers.** A bot (CodeRabbit and the like) is read once per PR, its findings verified like any other, and a missing bot review never blocks. A person's comment always gets a reply, a won't-fix with its reason; their requested changes come before any bot's.

**Learning** (`src/review/learn.ts`). A class of mistake the gate confirms on two or more tickets within a month becomes a candidate rule, which the person accepts or retires. When recent tickets keep ending `already-done` or `propose`, the lead's briefing says so. A rule can be broken on purpose, with a reason (`radar rule depart <id> --why`); the lead hears it, and a rule broken three times in a month is flagged for rewording. Guardrails (the policy engine's refusals, what's the person's to approve) aren't rules and are never routed around.

**Hand-back as a PR** (`src/tasks/pr-draft.ts`). The worker writes the pull request before the code, beside the ticket's context file, following the repo's conventions, and keeps it true as the work changes. The inbox shows it as the forge will (title, body, commits, diffstat, the review summary, its base), and "open the PR" publishes exactly that. Commits are clean before hand-back (no WIP commits, conventional messages, rebased, the repo's checks green); notes for the person stay in the handoff, out of the PR. Opening and pushing run as jobs, so the page never blocks.

**What's measured** (the Activity page, `radar metrics`): per role and kind of ticket, cost, rounds, repeat findings, resolution rate, the verifier's rejection rate, step-backs, proposals and how many were rejected, restarts, and time from ready to green.

## The review gate (src/review/gate.ts)

A worker's code doesn't reach the person until it's reviewed. When a coder hands back:
- two reviewers on different models review the diff against the base, blind to how it was made and to each other (`reviewTwice`): the first two of the code-reviewer's routes that can run; a blocked or failed route gives its place to the next on a different model (harness and model, ignoring connection and effort), except that a model whose run stopped on its connection being down (a limit or cap hit mid-review) may still review on another connection. The Codex service fills a place still open when it's set up and no Codex model has reviewed. When fewer than two reviewers ran, the `gate` event says so (`reviewers`, `alone`), and so does the review's `review_runs` note. The Codex service's configuration is fixed by how it signs in (`codex/subscription` on a ChatGPT plan, `codex/api` on `OPENAI_API_KEY`), so it doesn't pick from routes. It still starts like any agent: it runs as the `code-reviewer` role through the Codex adapter (`runRole`, given that configuration), under Radar's hook and policy, with `--ignore-user-config`, a read-only sandbox, and only the read, grep and find tools. It doesn't start on a configuration that's switched off or may train under the privacy switch (`layerOff`), nor on a held or capped connection (`routeBlocked`). A usage limit or a lost login records an `agent_exit` that holds its connection, and its runs go on the usage ledger;
- a verifier checks every finding against the code.

Only verified correctness or security findings block: they go back to the worker as a round. The rest is advisory, in the handoff. A blocked third review, or a finding back where a round fixed it, becomes a **step-back**: a read-only pass that proposes what to do instead.

Reviewers get the ticket's whole brief, so a scope note anywhere in it reaches them, and every earlier finding with what the worker decided about it (fixed, refuted, filed, duplicate) and why. A finding back at the same place as one filed elsewhere or marked a duplicate stops blocking only when the verifier, shown the earlier decision, says it's the same claim; it's recorded as advisory with that decision as its reason. Anything else blocks as before, a refuted one included: if the verifier still confirms it, the step-back decides. The base is the remote's copy unless the local branch has all of it and more (a local trunk), or there's no remote.

## Pull requests (src/prs/, src/forge/)

The PR follower polls once a minute: a light read of every open PR, plus full reads only for PRs that changed. On GitHub every read is paged or batched (`src/forge/github/github.ts`): the searches page by cursor, the followed PRs they didn't return go in batches, as do mergeability and full reads, and a batch GitHub's gateway drops after its ten seconds (a 502 or 504) is read again in halves (`inBatches`). A full read never carries mergeability on GitHub; the poll's is put on it before it's stored (`test/incidents/mergeability-dropped.ts`). From each stored read, `prStage` sorts a PR into ready, approved_blocked, feedback, needs_review or other (the PRs page's tabs, the `stage` field). It follows Radar's own PRs, ones handed to it (`radar pr adopt`), and ones where the person's review is requested.

- **Nothing internal goes out** (`src/forge/outbound.ts`, docs/plans/trackers.md): Radar's ids (`rd-…`, `ask-…`, `f-…`) are refused in everything sent to a forge, checked where it all passes: the router (PR titles and bodies on open and edit, replies, comments, reviews) and `forgePush` (a new branch's name; the messages of commits on no remote branch and, for a branch already there, with no equivalent patch on it, so a rebase of old commits passes; commits authored before the check began, `checkedSince`, aren't judged, so history built up before it still pushes). Branch names are title words with `-2`, `-3` when taken (`branchName`), never the id; a stacked PR's body names its parent by number (`stackedBody`); a trunk's PR lists its work by title.
- **Forges** (`src/forge/`): the follower, the shepherd and the review rounds talk to one `Forge` interface (`forge.ts`): poll, mergeability, full reads, one PR's state, reply, resolve, comment, review, re-run failed CI, find, open, edit, close and ready a PR. Each forge declares what it can do (`caps`); callers branch on those, never on a forge's name. Each forge is one adapter in its own folder (`ForgeAdapter`, `adapter.ts`), listed in `ADAPTERS` (`registry.ts`): what it's called, how it's reached (a vault token or its CLI's login), which hosts it is with no entry, whether Radar follows its PRs, its webhook events; core asks the adapter and never compares a kind (`test/forge-contract.test.ts`; writing one: `src/forge/README.md`). Adapters: GitHub through `gh` (`src/forge/github/`; github.com, Enterprise hosts gh is logged in to, and a chosen gh account per host or per owner), Forgejo and Gitea over their REST API (`src/forge/gitea/`, through `curl` with the token on stdin; checked live against Forgejo 17), and GitLab (`src/forge/gitlab/`), recognised but not followed yet. The router (`router.ts`) finds each repo's forge from its remote and the connected hosts (`hosts.ts`, config `forges`, `radar forge`), asks each forge only about its own repos, merges what they say, and prefixes another forge's ids (`host@id`) so actions route back; github.com's default account keeps its ids, so existing PR rows work unchanged. A forge that can't be read leaves the others' results.
- **Forgejo and Gitea**: threads are review comments grouped by file and line; a reply is a comment review at the same place; Forgejo has no resolve endpoint, so Radar replies with a marker and reads it back as resolved; drafts are a `WIP:` title prefix; checks are commit statuses; failed Actions jobs re-run by id (found from the run number in the status link). GitLab is next.
- **Webhooks** (`hooks.ts`): the conductor listens on `hookPort` (plain HTTP; a host on the LAN can't trust the hub's certificate) once a host has one (`radar forge hook`). A delivery counts only with the host's signature (X-Forgejo/Gitea-Signature, X-Hub-Signature-256, X-Gitlab-Token); it makes `PrWatcher.soon()` read within two seconds. Polling stays the source of truth.

- **Which forge a repo is on** (`src/forge/remote.ts`, `hosts.ts`), worked out the way git and ssh see it, never from the URL's text: the URL git uses (`git remote get-url`, which applies `insteadOf`), parsed in any form git takes; for ssh, the real host from `ssh -G` (so a profile alias like `git@github.com-personal:org/repo.git`, with `HostName github.com` in ~/.ssh/config, is github.com); then the host you connected for it, or an adapter that knows the host unasked (github.com, and the hosts the GitHub CLI is logged in to). `radar doctor` says for each repo where its remote resolves and whether its PRs can be followed.
- **Commit identity**: Radar's checkouts are worktrees of your clone, so your `includeIf` rules (by `gitdir:` or by `hasconfig:remote.*.url:`) apply in them as in the clone. A worker machine's copy points at the hub and lives elsewhere, so the hub sends the clone's resolved `user.name` and `user.email` with each assignment.

- **Rounds.** A PR that needs work (a failing check, a conflict, an unresolved review thread, requested changes) gets a round on its own ticket and branch. A round counts only when a worker ran it (`pr_round`), never when it's queued or refreshed.
- **Escalation and step-backs.** Two rounds that don't clear a finding escalate it to the person. Rounds that don't converge file a step-back. A round the lead queues by hand (`radar pr round`) keeps its brief; Radar's later reads are appended between markers. It's the lead's own call, so it doesn't count toward a step-back (its `pr_round` carries `hand`) nor as a round on the findings. A step-back's count starts over at the step-back, its decision, or its cancelling: a cancelled one isn't refiled for the same rounds.
- **A round that finds nothing left.** A round that ends `already-done` (the PR's fix reached the base some other way) gets no next round from the findings still open: the follower switches shepherding off for the PR, asks the person once whether to close it (`pr-close:<key>|<head>`, the same ask as a PR with nothing beyond its base), and records `pr_nothing_left`; the round's ticket waits in review for the lead's decision on the worker's case.
- **Merged or closed** (`src/prs/closeout.ts`). Every read runs the close-out for every merged or closed PR Radar knows, from the database alone, so it doesn't matter which path brought the PR there (a read that saw it close, one that failed half-way, `radar pr close`). It closes what the PR holds open: the work that is the PR (its own ticket, tickets on its head branch) is done when it merged and cancelled when it closed; its step-backs and Radar's reviews of it are cancelled, saying why; open asks about it (`pr-escalation:<key>…`, `pr-close:<key>…`, `review-draft:<key>`, or on those tickets) are withdrawn. A ticket in progress finishes first and is closed by the next read. Follow-ups (related to, or discovered from, its ticket) stay. `pr_closed` is recorded once per head, with what closed. The invariant `merged-pr-leaves-nothing-open` flags anything left.
- **Before work tied to a PR starts** (`prGoneBeforeStart`). The conductor reads the state of the PR a ticket is tied to (its own PR, a step-back's `pr:<key>`, an open PR whose head is the ticket's branch, or the PR whose head is its base) with one request (`Forge.prState`), just before it claims, on every machine path. Merged or closed: no worker starts and no attempt is spent; the PR is closed out, and the ticket goes to the backlog, assigned to the lead, saying why (`pr_gone_before_start`, news to the lead). A ticket the lead queues again after that starts. A read that fails starts the work anyway, and is logged.
- **The shepherd switch** (`prs.shepherd`). Off, a PR isn't followed: it's still read and shown ("not followed" on the PRs page and in `radar pr list`), but nothing is spent on it and nothing about it is said: no rounds, step-backs, escalations, asks or review drafts, no "ready to merge" news, and no news when it merges (its `pr_closed` is marked `followed: false`) or when its ticket holds up a chain; a queued round goes back to the backlog. A stored off survives every read, and `radar pr create` finding the PR already open. New PRs start at a setting by kind: `prShepherd` for ours (opened or adopted: rounds of fixes), `prReviews` for ones asking the person's review (a drafted review). A config from before `prReviews` keeps what `prShepherd` chose for both. The PRs page and `radar pr shepherd on|off <pr>… | --all` change it.

## Logging (src/lib/log.ts)

Every process writes JSON lines to `logs/<proc>.jsonl` with fixed core fields:

- `ts`, `level`, `proc`, `pid`;
- `event`, a dotted name such as `pool.lease`, `deps.skip` or `conductor.reap`;
- `msg`;
- flat context fields: `task`, `repo`, `slot`, `epoch`, `ms` and so on.

It also prints a readable line to stderr, so each tab is its own live log. `radar logs` merges and filters all of them. Logs rotate at 10 MB, keeping 3 files.

The field names are meant to map onto OpenTelemetry later (`task` becomes a span attribute, `ms` a duration) without renaming anything.

## The usage ledger (src/usage/)

Where tokens and time go, below the per-run `usage` row (which keeps its cost, for holds and spending caps). Three tables, numbers only:

- `run_context`: each run's compiled starting context, one row per section, written where the context is compiled (`startInfo` for a worker, `runRole` for a one-shot).
- `requests`: one row per model request; `tool_runs`: one per tool call. Both come from the **harness's own report** after the run (`Harness.ledger`), not its stream: Claude Code's transcript (`src/harness/claude-transcript.ts`; the stream reports each request's output from its first chunk and skips some subagent requests, while the transcript adds up to the run's total exactly), Grok Build's per-turn `usage.json` (one row per turn, grain `turn`, its window the turn's average). **Every run reaches the ledger**: a run whose harness keeps no report (pi, Codex) or whose report couldn't be read gets one row of grain `summary` from its `usage` row (`recordRunSummary`, written by `recordUsage`: its totals by class, its time and every tag, `usage_id` linking its cost; kind stays the run's). A report that arrives after it replaces it, and the conductor's catch-up (`catchUpSummaries`, with the lead's fold) adds any run still missing, older runs included, reading a harness's report by session where it keeps one. Every row names its `harness`. A worker folds its transcript where it ran and sends the rows through the worker API (`usage`), so worker machines count the same. One-shots get a session id so their transcript exists. Each request also has its window by category (`c_system … c_answers`, ≈) and its output's reasoning and call-argument parts (`o_reasoning`, `o_calls`), worked out at write time by `src/usage/categories.ts` from the fold's per-part estimates and the run's `run_context` sections, and scaled to the request's exact size. Radar's own session (the lead) has no run to end, so `foldLead` (`src/usage/lead.ts`) reads its transcript while it goes. The conductor runs it every two minutes and `radar usage` runs it before reporting. It adds only settled requests not yet recorded (by session and start time), tagged role and kind `lead`. Every start of `radar lead` (the first, a fallback, a switch) writes the `lead-session` note the fold reads (`recordLeadStart` in `src/lead/sessions.ts`); a harness with no session log is read through its `ledger()` by the session's id (Grok Build takes Radar's id, `--session-id`). Kind `lead` is only Radar's own session: a one-shot run as the lead's role (an inbox question) is `oneshot`. The same fold stamps Radar's sessions folded before their notes carried a configuration with the one their note, or a `lead_switched` away from them, names (`backfillLeadRoutes`), and leaves the rest empty.

**Unattributed.** A tag Radar can't pin is stored NULL, never a stand-in: Insights and `radar usage --by` show it as Unattributed (`(unattributed)` as a key and a filter), and Insights leads with the share of tokens with no role, configuration or model, by field. A stream is General for a ticket's run no stream matches, and Unattributed with no ticket. Views read fresh tokens (input + cache writes + output) and cache reads as separate measures, and a window reaching before the ledger covers every run and Radar's sessions (`ledgerCoverage`: the later of the first run's start and the first lead-session note) starts there and says so.

Every row is tagged when written by one function, `usageTags` (ticket, epic, stream, repo, role, configuration, connection, model, effort, machine, PR, kind), so history keeps the truth of the moment and every filter is an indexed `WHERE`. A session is recorded once. `radar usage --by` and `/api/insights/usage` read it (`src/usage/report.ts`). `/api/insights?scope=…&since=…` (`src/usage/insights.ts`) folds it, with `run_context` and the event log, into one shape for any scope (totals, the composition ≈, timing, by day, rankings, waste, and a single run's requests, markers and timing strip), which the web UI's Insights page, ticket page and stream page all draw; `radar usage --by waste` reads the same waste fold. Invariant `usage-complete`: the `usage` row of a run on a harness that keeps a ledger (`Harness.ledger`: Claude Code and Grok Build) names its session and has requests from its report (summary rows don't count) adding up to at least 99% of its tokens, which catches an adapter that stops reporting. Invariant `usage-attributed`: per day and harness, the ledger holds at least 99% of the tokens the runs' `usage` rows report; no row is kind `lead` without a lead-session note for its session; and every `lead_switched` is followed by a note of the session it started.

## Decisions

| Decision | Why |
|---|---|
| Harnesses are adapters in one registry, declaring what they support | Radar decides by capability (can it stop a tool call? steer? report cost?), never by a harness's name, so a new harness is one module (`src/harness/registry.ts`) |
| Radar's hook is the boundary for code-changing roles on every harness; a harness's own sandbox is a second wall where it fits | Codex's workspace sandbox keeps `.git` read-only, so a worker couldn't commit, and the one that tried wrote onto `main` through the clone. Code-changing roles run unsandboxed on all three harnesses, with the policy refusing commands that point git elsewhere; read-only roles keep Codex's read-only sandbox. The hook fails closed (`hookCommand`: if Radar can't run, it exits 2, which blocks). It reads commands as the shell will (`src/policy/shell.ts`: variables set in the command, quotes and escapes, `cd`, redirections, wildcards, symlinks, case on macOS), and holds shell commands to the same places the Write tool may write. It's still a guardrail that reads text, not a sandbox: a script an agent writes and then runs isn't read. |
| TypeScript 7 on Node 26 LTS, one runtime dependency (TypeBox) | Node runs TypeScript directly and ships SQLite (`node:sqlite`) and Temporal, so a clone runs with no build and no native addons. Time is Temporal throughout (`src/lib/time.ts`); the database stores epoch milliseconds. `pnpm build` emits `dist/` for publishing, because Node won't run TypeScript inside `node_modules`. pnpm workspace, ready for plugin packages. |
| All SQL in one data layer, with TypeBox contracts | A table written from a dozen modules can't be reasoned about or moved: a worker machine's copy, or another engine later, needs one seam. TypeBox is the one runtime dependency because a schema that is also a type is what lets a test hold each contract to its live table; hand-written types drift silently. It has no dependencies of its own. |
| SQLite state table + append-only event log | Fast queries for the queue and the UI, plus a full history. Pure event sourcing adds projection machinery a single-machine tool doesn't need. Beads' experience was that syncing SQLite with JSONL "proved too fragile" for multiple agents, so there's one store, not two. |
| Short random ids (`rd-xxxxxx`) | Collision-checked, easy to type, and safe across branches. |
| Herdr instead of launchd/daemons | Every process is a visible tab you can read, stop and restart. Nothing runs that you can't see. |
| Worktrees of your own clone | They share one object store, and `git worktree list` in your repo shows exactly what Radar has. |
