# Plan: machines, harnesses and forges

Status (2026-11-30, second revision): the harness registry, the worker API boundary and worker machines are built. This revision reads the built code against the design (section 0) and adds a second round of research on what's left: checkout setup and private registries on a node (section 3), the long tail of agents (section 1) and the forges (section 4). Sources at the end. "The hub" below is the machine with the database (the conductor, the lead, the UI); it's not the lead agent.

**Built:**
- Models in four layers, with a switch at each layer, spending caps, scorecards, and the lead moving across configurations ([MODELS.md](../MODELS.md)).
- This machine as `local`, with its switch, worker cap and labels deciding placement.
- `radar tell` and `radar peek`.
- **The harness registry** (section 1): one adapter per harness, each declaring what it supports; Codex as the third harness, tested end to end.
- **The worker API boundary** (section 2) and **worker machines** (section 3): `radar hub`, `radar machine add`, `radar node join|run`. Tested end to end between two homes on one Mac, in the suite (`test/node.test.ts`) and live with pi on DeepSeek: the policy on the node, the branch home over git, the review gate on the hub, `radar tell` reaching the remote worker. How it works: [ARCHITECTURE.md](../ARCHITECTURE.md), "Worker machines".

- **Node hardening** (section 0, built 2026-11-30): the version check, fencing when cut off (with salvage refs), pushing after every commit, orphaned runs, machine events for the lead and the machine in `radar now` and `radar peek`, pool size per machine, the address warning and reachability check, the spending limit per run, log retention, a pre-push hook's refusal back to the worker, and placement preferring the machine that ran a ticket last. Tests: `test/node-hardening.test.ts`. Output offsets stay as they are (the node's log is the record).

- **Checkout setup and health checks** (section 3, built 2026-11-30): `setup`, `up`, `health` and `down` per repo with per-machine overrides, process groups and timeouts, a failed step ruling the machine out for the repo with a backoff (rechecked by the next run there), and the start-up sweep. One change from the design: a compose file doesn't turn the compose steps on by itself (`radar repo services <repo> compose` does), since a compose file meant for deploying would start on every lease. Caches needed nothing: pnpm's store, uv's and pip's caches are already per user, so every checkout on a machine shares them. Tests: `test/steps.test.ts`.

- **Private registries on a node** (section 3, built 2026-11-30): the hub forwards GET and HEAD for a run's repo's registries with its own credential, rewrites tarball URLs through the node's door, and caches tarballs. Tested against a stand-in registry (`test/registry-proxy.test.ts`); not yet with a real pnpm install on a second machine (add it to the real-machine test). Python indexes and private git dependencies stay for later, as planned.

- **The rest of worker machines** (built 2026-11-30): adding and removing a machine from the UI (the join command with a copy button; no QR code: the code is pasted on a computer, and a QR waits for the phone, `docs/plans/mobile.md`), and a node's runs in Herdr panes there. The pane follows the run's output; the run stays the daemon's, so stopping, fencing and the start-up sweep are unchanged.

- **The forge interface, step 1** (built 2026-12-01): GitHub behind it unchanged (with Enterprise and a gh account per host or owner), Forgejo and Gitea over REST (checked live against Forgejo 17 in Docker: open, find, review requests, threads, reply, resolve by marker, checks, edit, ready, close, a bad token; and end to end through the follower: createPr, syncPrs queuing a round, replyThread), `radar forge` to connect hosts, and webhooks (live: a signed Forgejo delivery wakes the follower, a wrongly signed one is refused). Not yet: the GitLab, and re-running Forgejo Actions with a real runner (the Git hosts page has since shipped).

**Not built, in order** (the reasons are in "Order and dependencies"):
2. **A test across real machines**: this Mac as the hub and a second computer as a node, from a written list of failures (section 3), plus placement preferring the machine that ran a ticket last.
6. **The rest of the forge interface** (section 4): GitLab, and re-running Forgejo Actions with a real runner.
7. **The long tail of agents** (section 1): one adapter driven by data for the agents whose hooks follow Claude Code's shape (Copilot CLI, Factory Droid, Qwen Code, Kimi, Kiro, Crush, Goose), then OpenCode; a generic ACP adapter for the rest, with an advisory veto only.
8. Proxmox provisioning (optional: any machine that can run Node, git and an agent can be a node).

Each section below says what the research changed.

## The problem

Radar runs everything on one machine: the conductor, the lead, the UI, the database, and every worker with its checkout. That caps the work at one machine's CPU, memory and disk, and at the models that machine can reach. It also speaks only to GitHub, and only through two agent CLIs.

The use case that prompted this plan: a Proxmox host running several VMs on a home network, with a self-hosted Forgejo as the git remote. One *hub* machine coordinates (conductor, lead, UI, logs). The other machines run workers, each with its own clones, checkouts, test infrastructure and models.

## What we want

1. **Machines are a thing you see and set up**, in the UI and the CLI: name, resources, worker cap, labels, repos and the models each offers. *(This machine: built.)*
2. **Each layer of a configuration can be switched on or off**, and work falls through when one is held. *(Built.)*
3. **Work goes where it fits**: a machine with the repo, the labels a ticket needs, a runnable configuration, and room. *(Built for one machine.)*
4. **Worker machines hold no forge token and no copy of Radar's vault.** The hub holds the credentials (models: section 3).
5. **Adding a harness, a forge or a machine is one adapter in a registry** (the pattern `docs/plans/modules.md` generalises), not changes across the app.
6. **One machine stays exactly as today** until a second is added.

## Principles for what's next

The research points the same way for every remaining piece:

- **An interface per outside thing, with declared capabilities.** Harnesses, forges, launchers, the worker's link to the hub and VM provisioning each sit behind an interface. Each implementation says what it can do (`supports`), and Radar degrades by capability, never by name. Agents and forges change fast: Gemini CLI dropped subscription logins in one release (June 2026), and Forgejo gained job reruns only in v17. Code that branches on a capability survives that; code that branches on a vendor's name doesn't.
- **Radar's own model inside.** Adapters translate the outside world (ACP sessions, Codex app-server items, Forgejo review comments) into Radar's events and types. Outside types never leak past an adapter.
- **One store, no second server.** SQLite is the only state. Every comparable system that adds a framework (Temporal, Inngest, Restate) also adds a server and an execution model. Radar's needs are one lease table, which it already has.
- **Fencing and idempotency everywhere a network is crossed.** Claims already carry an epoch that every write is checked against. Remote calls also carry an idempotency key, so a lost response can't run work twice: Forgejo's runner shipped that fix in March 2026, after a lost claim response left a job stuck.
- **Policy decided where the agent runs.** The guardrails never wait on a network, and they never fail open.

## Today: what assumes one machine

| What | Where | Why it's local |
|---|---|---|
| A worker | `radar work <id> --epoch N` in a Herdr pane (`src/herdr/launcher.ts`) | started over Herdr's local socket |
| The worker's state | `src/conductor/worker.ts` | heartbeats, hand-back and the review gate open the database directly (about 100 call sites across the worker, pool, gate and hook) |
| Every `radar …` the agent runs | about 20 commands: `done`, `new`, `ask`, `show`, `note`, `finding`, `pr push`… | each opens the database |
| The guardrail hook | `radar hook pre-tool`, `post-tool` and `prompt` (`src/hook/hook.ts`) | reads policy files, writes `tool_calls` and delivers messages from the database |
| Checkouts | `src/pool/pool.ts` | worktrees of the clone, rows in `slots` |
| Pushing and PRs | `src/prs/prs.ts` | the `gh` CLI, logged in on this machine |

What helps:
- The CLI and UI already go through one layer for records (`perform` in `src/resources/registry.ts`).
- The UI server already serves that layer over HTTP, with a token.
- Claims are fenced by epoch.

## 0. What the built code still owes the design

Read against sections 2 and 3 (2026-11-30). Each is small; together they're what stands between "worked between two homes on one Mac" and "safe to leave running on a second computer".

| Gap | Where | What happens today | The fix |
|---|---|---|---|
| No version check between hub and node | `src/node/hub.ts`, `node.ts` | The guardrails are code, not files, so a node on an older Radar quietly applies older rules; a changed call shape fails mid-run | The poll carries the node's version and the protocol's; the hub refuses work to a node it doesn't match and says so in `radar machine` and the UI |
| A node that can't reach the hub keeps running | `runAgent` in `src/conductor/worker.ts` | A failed heartbeat keeps the last answer ("ok"), so a cut-off node runs on past its lease while the hub reaps and re-queues the ticket: two runs of one ticket until the node is back and told to stop | Count the time since the last answered heartbeat; past the lease, stop the agent and keep its work as a WIP commit for the hub to take when it's back (the plan's "stops its runs when their leases lapse") |
| A dead node loses its run's work | `pushBranch` in `src/node/node.ts` | The branch goes to the hub only at hand-back, so a node that never comes back (a dead VM, a wiped laptop) takes every commit with it | Push the branch to the hub after every commit (the post-tool hook sees the commit; the push goes through the loopback door), so a lost node loses only uncommitted edits and the ticket can be requeued elsewhere at once |
| A refused push says almost nothing, and repo hooks run by accident | `src/prs/prs.ts:495`; the node's bare clone | A failed push keeps the last 3 lines of stderr ("failed to push some refs"); two PRs failed that way on 2026-11-30, very likely the repo's lefthook pre-push. Whether a repo's hooks run on a node depends on whether an install happened to write them into the bare clone | Keep the full output in the event and with the ticket. Decide hooks explicitly (decision 5): pushes to the hub never run them (it's transport, not publishing); pushes to the forge run them by default, with a per-repo switch, and a hook's failure goes back to the ticket as a finding with its output |
| Machines don't reach the lead | `src/lead/wake.ts`, `radar now`, `radar peek` | A dead node shows only in the UI, or when a lease lapses | Events the lead hears: a machine going offline or coming back (with the runs that were stopped), a version mismatch, a setup step failing on a machine. `radar now` and `radar peek` say which machine a run is on |
| A killed daemon can orphan its runs | `runNode` in `src/node/node.ts` | Its `work-run` children may outlive a `kill -9` and run unsupervised | Runs in the daemon's process group, and a daemon at start-up stops any run of this home it didn't start |
| A node's pool size is fixed | `nodeRepo` in `src/node/node.ts` | Every repo gets 8 checkouts on every node | Per machine and repo, set on the hub (`radar machine set <name> --pool web=3`) and sent with the assignment |
| The hub's address is a guess | `hubUrl` in `src/machines/trust.ts` | Without `hubUrl`, the join code carries the first IPv4 address, which can be a VPN's | `radar hub` lists each address it listens on; `radar machine add` warns when there's more than one and `hubUrl` isn't set; `radar node join` checks it can reach the hub before saving |
| Output can be lost | `flush` in `runAgent` | Up to 2,000 lines are kept and retried; a worker that dies loses what hadn't gone. The node keeps the full log | Fine for now: the node's log is the record. Offsets and resend (as designed) only if peeking at a remote run proves unreliable |
| Install and setup on a node | `lease(..., {deps: false})`, then `ensureDeps` | The install runs as on the hub, but a private package fails (the node has no registry credentials) and there's no setup or health check | Section 3, "Checkout setup" and "Private registries" |

## 1. A harness registry

**Built (2026-11-30):** `src/harness/registry.ts` lists the adapters (`HarnessAdapter` in `src/harness/harness.ts`): Claude Code, pi, Codex and Grok Build. Each says what it supports, discovers its connections and models, says what `--model` and the environment get, and speaks its hook's format. Nothing else branches on a harness's name. Adding one is one adapter (`src/harness/README.md`).

What building Codex taught (codex-cli 0.172, tested on OpenRouter with DeepSeek V3.2 end to end: a worker, the review gate and local landing):
- **Codex's hooks are a hard veto and can be passed entirely on the command line** (`-c hooks.PreToolUse=…` with `--dangerously-bypass-hook-trust`), so nothing in `~/.codex` is touched. A deny must carry exactly Codex's three fields. Its PostToolUse `additionalContext` delivers `radar tell` messages. MCP tool calls go through the PreToolUse hook too (verified). `--ignore-user-config` works for `codex exec` only: the interactive app (the lead) rejects it and reads your `config.toml`. So the lead pins `model_provider`, switches off your own MCP servers by name (`mcp_servers.<name>.enabled=false`, from `codex mcp list`), and runs `--no-daemon`, so that its session runs in its own process with the environment Radar gave it.
- **Its workspace-write sandbox keeps every `.git` read-only**, so a worker can't commit in its checkout. A worker whose commit failed pointed git at the clone (`GIT_DIR=…`, `commit-tree`, `update-ref`) and wrote onto `main`. The policy now refuses that for every harness, and Codex runs code-changing roles without its sandbox, like Claude Code and pi (read-only roles keep its read-only sandbox).
- **Codex reads files through its shell**: a reviewer (read, grep, find) was refused every `cat`. The policy now lets a role whose tools only read run read-only commands; Claude Code and pi never offer such a role a shell.
- Codex reports tokens, not dollars (priced from the catalog on OpenRouter), and `codex exec` exits 0 on some failures (a spend cap arrives as `turn.failed`).

**Still to do here:** the long tail (below, revised by the second round of research). Codex's app-server (rate limits before they're hit, `turn/steer`) only if `codex exec` falls short.

**Why first:** every remaining piece runs agents, and a third harness is the most likely change to come along.

**What the research found** (late 2026):

- **ACP (Agent Client Protocol, from Zed) is the common denominator.** 52 agents are listed. Claude Code and Codex have official adapters under the ACP organisation, Gemini CLI speaks it natively (`--acp`), and pi has a community adapter. Its v1 has sessions, streamed updates, tool-call permission requests, model and thought-level options, usage (context and cost), and resume. Its v2 (in beta) reworks the prompt lifecycle to allow queued messages.
- **ACP alone can't carry Radar's guardrails:**
  - its permission requests happen only when the agent chooses to ask, and never in auto modes;
  - it has no mid-run message in v1 core;
  - it doesn't report rate limits.

  Native hooks are hard vetoes: Claude Code's PreToolUse, pi's `tool_call` event, Codex's PreToolUse hook and its app-server approval requests, and Gemini CLI's BeforeTool.
- **Codex's app-server** (JSON-RPC over stdio) is the richest protocol of the lot: approval requests per command and file change, `turn/steer` for mid-run messages, models with their efforts, token usage, and `account/rateLimits`.
- **Claude Code** also takes further user messages on stdin in headless mode (`--input-format stream-json`), a cleaner mid-run path than the PostToolUse hook Radar uses today. A message sent during tool calls is read once they finish (a `priority` field sets when); only an interrupt stops a model call in flight. Note `--bare` skips hooks, so Radar must never pass it.

**The second round (2026-11-30): the long tail is mostly Claude Code's hook shape.** Most agents copied Claude Code's PreToolUse hook: JSON on stdin, and a deny as exit code 2 or a decision on stdout that the agent sees. They differ in the name of the deny field, where the hook is configured, and whether a hook that crashes or times out fails open.

| Agent | Hard veto | Configured without touching the person's home | Steer mid-run | Headless JSON, usage | Models |
|---|---|---|---|---|---|
| Copilot CLI | `preToolUse`, `permissionDecision: "deny"` or exit 2; fails closed on a crash, **open on a timeout** | `COPILOT_HOME` moves its home; repo hooks in `.github/hooks/`, and it also reads `.claude/settings.json` | queued messages interactively; headless unconfirmed | `-p --output-format json`, usage included | `--model`; your own endpoint through `COPILOT_PROVIDER_BASE_URL` |
| Factory Droid | `PreToolUse`, exit 2 or deny; `onFailure: "block"` fails closed | **`--settings <file>`**, a layer above project and home | `--input-format stream-jsonrpc` (`add_user_message`, interrupt) | `-o json` with tokens | `-m`, `-r`; your own models only in its home settings |
| Antigravity CLI (Gemini CLI's successor) | `PreToolUse`, `decision: "deny"` with a reason | only the workspace's `.agents/hooks.json` or the home's; no flag | `injectSteps` at invocation boundaries; stream-json stdin | `-p --output-format stream-json`, tokens | `--model`, `--effort`; logins only, no API key documented |
| OpenCode | a plugin's `tool.execute.before` throws; **subagent calls bypass it** (issue #5894) | `OPENCODE_CONFIG_CONTENT` (inline config) | unconfirmed | `opencode run --format json` | `--model provider/model`, `--variant`; OpenRouter and custom endpoints |
| Goose | `PreToolUse`, exit 2 or `decision: "block"`; **fails open by default** | plugin folders in the project or home | – | `goose run --output-format stream-json` | providers incl. OpenRouter |
| Qwen Code, Kimi, Kiro, Crush, Cline | Claude-shaped `PreToolUse` (Cline: `cancel: true`; Kiro may not stop a call it already auto-approved; Crush skips hooks in subagents) | unconfirmed | unconfirmed | Qwen and Cline have JSON output | unconfirmed |
| Cursor CLI | `preToolUse`, `permission: "deny"` | project or home `hooks.json` | – | `-p --output-format stream-json` | `--model`; no custom endpoint |

- **Cursor CLI: not now.** Forum reports through November 2026 say its hooks don't fire in headless mode on some builds and never on Linux, and its hooks documentation now redirects to another product's site.
- **Gemini CLI** lost subscription logins on 2026-06-18 and is being replaced by Antigravity CLI. Adapt Antigravity, not Gemini CLI.
- **ACP v2 is still a draft** (first published 2026-07-20). Neither version lets a client force a veto: the agent asks permission only when it chooses to. Usage (`usage_update`) is stable; steering is deferred to a later RFD.

**The revised long-tail design:**
1. **One `ClaudeShapedHookAdapter` driven by data**: a JSON description per agent (the command and its headless and model flags, how its hook is installed for one run, the event and field names, the deny value, the fail-closed switch, how usage is read). Copilot CLI and Factory Droid first (both can be configured per run without touching the person's home, and both have real vetoes), then Qwen, Kimi, Kiro, Crush and Goose once each is checked live. Radar always turns on failing closed where an agent defaults to failing open (Copilot's timeouts, Goose, Droid).
2. **Native adapters** where the mechanism differs: OpenCode (a plugin passed inline), once a test confirms its subagent bypass is closed or Radar refuses its task tool; Antigravity, whose hook file has to go into the checkout (kept out of commits through `.git/info/exclude`).
3. **A generic ACP adapter** for any agent left, marked `veto: "advisory"` with the warning that already exists (`vetoWarning`). Untested idea: an agent that runs its shell and file edits through the client's ACP `terminal` and `fs` methods would give Radar a real choke point; check per agent before relying on it.
4. **Claude Code's steering** moves to stream-json stdin when it's next touched, keeping the hook as the fallback.

**The design:**

```ts
type HarnessAdapter = {
  name: string;                              // "claude", "pi", "codex", "acp:goose"
  detect(): { installed: boolean; version?: string };
  connections(): ConnectionStatus[];         // how it reaches models, and how each authenticates
  models(connection): Offer[];               // with prices, context and effort levels where known
  supports: { veto: "hard" | "advisory" | "none"; steer: boolean; effort: boolean; usage: boolean;
              rateLimits: boolean; resume: boolean };
  start(spec): AgentRun;                     // headless; streams Radar's own events
  interactive(spec): string[];               // for the lead
  sessionFile?(cwd, id): string | null;      // for the lead's fallback
};
```

There are two families of adapter:

- **Native adapters**, where the guardrails matter: Claude Code and pi (refactored from today's), and Codex through its app-server.
- ~~One generic `AcpAdapter` for the long tail~~ (superseded by "The revised long-tail design" above: most of the long tail has Claude-shaped hooks, which are hard vetoes; ACP stays for what's left, written against v1).

**The policy rule that follows (decided):** a harness whose `veto` isn't `hard` still runs any role: the choice is the person's. Radar warns, on the harness's card and on every role that changes things and lists it, that its guardrails can only advise that agent (`vetoWarning`). The Models page shows each harness's capabilities beside its switch.

**What it replaces.** These become the registry's:
- `HarnessName`;
- the harness patterns in `parseRoute` and `validateCatalog`;
- `discover()`, `harnessByName`, `HARNESS_EFFORTS` and `sessionFile`;
- the agent-environment allowlist.

Configurations stay `harness/connection/model@effort`, with the harness name now open-ended (`acp:goose`).

## 2. The worker API boundary

**Built (2026-11-30)** and tested: in the suite (`test/node.test.ts`, two homes over loopback) and live.

- **One interface, two implementations.** `WorkerApi` (`src/conductor/worker-api.ts`) is the run loop's six calls: `start`, `heartbeat`, `output`, `events`, `ended`, `finish`. `LocalWorkerApi` calls the functions directly; `RemoteWorkerApi` (`src/node/node.ts`) sends them to the hub. `runAgent` is the one run loop, for both.
- **The agent's own `radar` commands** (`done`, `ask`, `note`, `finding`, `new`…) aren't in the interface: on a node they're forwarded to the hub and run there as that run, the run's token saying who it is.
- **A token per run**, scoped to its ticket and epoch like a CI job token, dead with the claim. The hub stores only its hash.
- **Every mutating call** carries the epoch (fencing) and an idempotency key: a retry gets the first answer.
- **Policy stays local.** The hook decides on the machine the agent runs on, with that machine's Radar (the rules are code, plus the role file the hub sends with the run). Tool calls and refusals are recorded locally and shipped every few seconds, so a dropped link neither blocks a tool call nor lets one through.
- **The hub settles a run's end**: its exit code (a clean exit after a failed model call fails, unless the work was handed back), and the hand-back itself.
- **What runs where:**
  - *on the worker's machine:* the checkout pool, the install, the harness, the guardrail hook;
  - *on the hub:* the database, scheduling, the review gate (in a temporary checkout of the pushed branch: it needs the database for rounds and findings), the PR follower, forge credentials, the vault.

## 3. `radar node`: worker machines

**Built (2026-11-30)**: `radar hub`, `radar machine add|remove`, `radar node join|run` (`src/node/`). How it works in full: [ARCHITECTURE.md](../ARCHITECTURE.md), "Worker machines". It follows the research's consensus (GitHub's, GitLab's, Buildkite's and Forgejo's runners, and Claude Code's self-hosted runner): workers always dial out, claims are leases renewed by heartbeat, and reconnecting is the normal path, not an edge case.

- **Transport: HTTPS long-polling** to the hub's port (7421). A node's poll says what it runs and what it offers, and waits up to 20 s for an answer: work for it, and runs to stop (their claim moved on). Failed polls back off exponentially with jitter, up to 30 s. No WebSocket: the same semantics, no server dependency, nothing to reconnect.
- **Pairing.** `radar machine add <name>` prints a join code, good for 10 minutes and once. It carries the hub's URL and its self-signed certificate's fingerprint, which the node pins. `radar node join <code>` trades it for a machine token; the hub stores only its hash, and `radar machine remove` revokes it. Tailscale is an option off the LAN, not a requirement.
- **A loopback door on the node**: the daemon forwards every request from 127.0.0.1 over the pinned connection, so runs, git and hooks need neither the certificate nor the machine's token.
- **Leases.** Each run heartbeats every minute against a five-minute lease, and promises longer before an install. Cancellation is the poll's stop list, backed by the lease. (A node cut off from the hub doesn't yet stop on its own: section 0.)
- **Git.** The hub serves its clones over smart HTTP (`git http-backend`) behind the machine's token, and a pre-receive hook lets a node push only the branches it's working on. A node keeps a bare clone, starts a ticket from `refs/radar/start/<ticket>`, and pushes the branch home at hand-back (after every commit, once section 0 lands). Pushing to the forge stays on the hub. Commits carry the identity the hub's clone resolves to.
- **The node mirrors each ticket into its own Radar home**, so the pool, the policy and the stuck detector run unchanged.
- **Output.** Transcript lines ship in batches (what `radar peek` shows), with steps and refusals; a failed batch is retried with the next, up to 2,000 lines. The node keeps the full log.
- **Steering.** `radar tell` queues messages on the hub; the node's hook fetches them, so it works unchanged.
- **Per machine**, on the hub: its switch, worker cap and labels; its offers (harnesses, connections and models, discovered on the node); its repos' pool sizes and step overrides (section 0 and "Checkout setup" below).
- Not yet: the gaps in section 0, checkout setup and private registries (designed below), placement preferring the machine that ran a ticket last (below), and a node's runs in Herdr tabs there.

### Model credentials and spending on a node (decided 2026-11-30)

Want 4 keeps forge tokens and the vault on the hub. Models are the other credential:
- **A node uses its own logins** for subscription connections (a Claude or ChatGPT login): discovery runs there and reports which are ready, and placement uses only those (`nodeCanRun`). They're the person's own logins on their own machine, and they can't be forwarded.
- **An API-key connection is forwarded by the hub** (`hubSecret` on each adapter: `claude/api`, `codex/api`, `codex/openrouter`): the key goes with the run, in that run's environment only, never to disk. The next step is the same as registries: the hub forwards the model traffic itself, so the key never leaves the hub. That's for later; the run's environment is today's boundary.
- **Spending caps hold across machines** because spending is counted on the hub from usage reports. A node cut off from the hub could overspend before it reports, so **each assignment carries a spending limit for that run**: what's left under the connection's cap, split by the runs it allows at once. The node stops the run when its own count reaches it, and reports why.

### Placement prefers the machine that ran a ticket last

Review rounds, shepherd rounds and requeues restart the same ticket, and the machine that ran it last has the checkout, the install and the containers warm. Placement tries that machine first when it's online, fits and has room, and otherwise places anywhere. One column (`tickets.last_machine`), set when a run starts.

### Transcripts on a node

A node's transcripts are redacted as the hub's are: `runAgent` passes the agent's output through `redact` (`src/lib/redact.ts`) before it's printed, logged or shipped, with the run's known secrets registered first. A node keeps its logs for a fixed time (`nodeLogDays`, 14 by default), pruned by the daemon at start-up and daily. A secret the redactor doesn't know (an environment value no pattern matches) can still reach a log: the fix for that is the allowlisted agent environment, which already applies on a node.

### What the real-machine test must show

A written list, each run by hand on the second computer, with what should happen:

| Do this | What should happen |
|---|---|
| Cut the network mid-run (Wi-Fi off) | The node stops the agent once its lease lapses and keeps its work; the hub re-queues the ticket after the lease; the lead hears "box is offline". Back online: the node is told the old run is stopped, the branch already on the hub has every commit |
| `kill -9` the node daemon mid-run | Its agent dies with it (same process group); the lease lapses; the ticket goes back without counting against the agent; restarting `radar node run` cleans the stale checkout |
| Restart the hub mid-run | The node's calls retry with the same idempotency keys; the run carries on; nothing is recorded twice |
| Join a node on an older Radar | The hub refuses it work and says why, in `radar machine`, the UI and to the lead |
| Two nodes polling for one ticket | One gets it; the other gets nothing (the claim's epoch); never two runs |
| Fill the node's disk | The install or checkout fails before the agent starts; the machine and repo are marked unhealthy and the ticket goes elsewhere (decision 4) |
| A repo with a private package (GitHub Packages) | The node's install gets it through the hub, with no token on the node; a second node's install gets the tarball from the hub's cache |
| Run with `hubUrl` unset on a machine with a VPN | `radar machine add` warns; `radar node join` says the hub isn't reachable at that address, before saving anything |

### Checkout setup and health checks (designed 2026-11-30)

Every comparable tool runs the same stages: an install that can be cached, a step on each new piece of work, services started, then a gate before the agent begins (Dev Containers' lifecycle and `waitFor`, Conductor's setup, run and archive scripts, Copilot's `copilot-setup-steps.yml`, Codex cloud's setup and maintenance scripts). Isolation comes from a unique name and a block of ports the tool hands in, never from the script's own logic.

Radar already has half of it, on every machine: the lockfile-gated install (`install`, `lockfiles`), and per checkout `COMPOSE_PROJECT_NAME=radar-<repo>-s<n>` and `RADAR_PORT_BASE` (a block of 20). What to add:

- **Three more steps per repo**, beside `install`, each an argv with a timeout:
  - `setup`: on every lease, after the install (migrations, generated files, a `.env` from `.env.example`);
  - `up`: start services, then `health` until it passes or times out. A repo with a compose file gets `docker compose up -d --wait --wait-timeout <s>` as its default;
  - `down`: on release (`docker compose down -v` by default for a compose repo), plus a sweep at start-up of `radar-*` compose projects no checkout holds.
- **Where they live:** in Radar's repo settings on the hub, like `install` today, sent to nodes with the assignment. A repo can point them at a script it keeps (`setup: ["./scripts/radar-setup.sh"]`), which is how Conductor users share theirs. A machine can override a step (`radar machine set box --step web.up=...`) for what differs between machines.
- **Failure** (decision 4): a failed `install`, `setup`, `up` or `health` stops the run before the agent starts. It's the machine's fault, not the agent's, so it costs no attempt. That machine and repo pair is marked unhealthy, with the step's full output; the ticket is placed on another machine at once; the pair's health is rechecked later (an `up` and `health` on a free checkout, backing off). The lead hears which step failed on which machine. The ticket waits only when no machine can run it. A failed `down` is logged and retried by the sweep; it never blocks a release.
- **Processes:** each step in its own process group; on timeout SIGTERM, then SIGKILL after 5 s.
- **No secrets in the steps' environment**, beyond the registry credentials below for `install`.
- **Caches** shared by the machine's checkouts: pnpm's store already is; uv and pip caches likewise, by setting their cache directories once per machine.

### Private registries on a node (designed 2026-11-30)

Today the hub supplies registry tokens to installs through `radar registry` (a token command, an environment variable or the vault), passed as `npm_config_//<host>/:_authToken` for that one command. A node holds no such token, and mustn't (want 4). GitHub Packages makes per-node tokens worse: outside Actions it takes a classic PAT.

The design: **the hub forwards registry traffic.**
- The hub serves `/registry/<host>/…` and forwards to `https://<host>/…`, adding the credential it already knows for that host. The node's installs get `npm_config_@scope:registry=<hub>/registry/<host>/` for each private scope and `npm_config_//<hub>/registry/:_authToken=<the run's token>`, so only a run's short-lived token reaches the node, scoped to reading the registries its repo uses, and dead when the run ends.
- Tarballs are immutable: the hub can cache them by URL, which speeds up every node after the first. Metadata isn't cached (or briefly), so new versions appear at once.
- In-house forwarding, not Verdaccio: a few dozen lines on the hub's existing HTTPS server, and no second server to run.
- Python (`PIP_INDEX_URL`) and private git dependencies work the same way later: git through `url.<hub>/git/.insteadOf` set by `GIT_CONFIG_*` for the install only, against an allowlist of repos the hub mirrors.

## 4. A forge interface

**Decided:** one set of operations, whatever hosts the repo. Each repo's forge comes from its remote (a host Radar recognises, or one the person names: `radar repo set web --forge forgejo --forge-url https://git.home`), and the credentials from the vault. Switching a repo from GitHub to Forgejo, Gitea or GitLab is a configuration change; the PR follower, the shepherd and the review rounds sit above the interface and don't change. Adapters, in order: GitHub (today's code, moved behind it), Forgejo and Gitea (one REST API, with capability checks for their differences), then GitLab (merge requests; resolvable discussions map cleanly onto threads).

**Forgejo 17** (Codeberg's live API, November 2026) covers most of what Radar does on GitHub, through REST. These need workarounds:

| Operation | GitHub | Forgejo 17 | Fallback |
|---|---|---|---|
| Find a PR by branch | GraphQL batch | `GET /pulls?head=` (check the version) | per branch |
| Review threads | thread objects | comments per review, with `resolver` | build threads by (path, line) |
| Reply in a thread | `in_reply_to` | none | a COMMENT review at the same path and line |
| Resolve a thread | mutation | not in the API (Gitea has it; Forgejo hasn't adopted it) | reply "addressed in <sha>", record it in Radar; detect the endpoint at runtime |
| Draft | native | a title prefix (`WIP:`) | toggle the prefix |
| Rerun failed CI | rerun failed jobs | `POST /actions/jobs/{id}/rerun` (new in 17) | loop over failed jobs; before 17, unsupported |
| Mergeability | enum + state | a boolean | poll again after a push |
| Batching | GraphQL | none | per-PR fan-out, cached |

**The interface,** shaped like Renovate's platform layer:
- `capabilities()`;
- `listPRsForBranches`;
- `getPRState`, returning normalised `Thread {id, path, line, comments, resolved, resolvable}` and `CheckRun {name, status, conclusion, rerunnable}`;
- `createPR`, `updatePR`, `closePR`, `setDraft`, `rerunFailed`;
- `replyToThread`, `resolveThread` (which may answer "unsupported");
- `submitReview`, `postComment`;
- optionally `parseWebhook`.

`git push` stays outside it, in the shared git layer. On a LAN, webhooks are a hint to read sooner; polling stays the source of truth. No existing library covers threads, resolution, reruns and drafts across forges, so it's a thin in-house layer calling Forgejo's REST directly. The PR follower's logic (rounds, step-backs, the shepherd switch) moves above the interface unchanged.

**Built ahead of it (2026-11-30):** `src/forge/remote.ts` finds each repo's real host the way git and ssh do (git's own URL with `insteadOf` applied, `ssh -G` for an alias, the hosts `gh` is logged in to). It's the interface's "which forge, which host" step.

**The second round (2026-11-30):**
- **GitHub, several accounts:** `gh` picks the account per host, never per directory. Per call, Radar can pass `GH_TOKEN` from `gh auth token -u <user> -h <host>` (it refreshes an expired token), and `GH_HOST`, or `GH_ENTERPRISE_TOKEN` for an Enterprise host. So the GitHub adapter takes a `ghUser` per repo, with `gh`'s active account as the default. Nothing is copied: the token lives in that one command's environment.
- **Gitea** has had `POST /repos/{owner}/{repo}/pulls/comments/{id}/resolve` and `/unresolve` since February 2026; Forgejo 17 still has neither, nor a reply. Replying on Forgejo and Gitea is a new review comment at the same path and line (`POST …/pulls/{index}/reviews/{id}/comments` adds to a review); the `Resolver` field reads whether a comment is resolved. Threads are built by (path, line), as planned.
- **Gitea webhooks** name three review events (`pull_request_review_approved`, `_rejected`, `_comment`) and send `workflow_run` and `workflow_job` for Actions. Forgejo 17 changed its workflow events and doesn't document the review ones. Webhooks stay a hint; polling stays the truth, so this only decides what's worth listening for.
- **GitLab** maps cleanly: discussions with `position`, `resolvable` and `resolved`; a reply is a note on the discussion; resolve is `PUT …/discussions/:id?resolved=true`; `GET …/merge_requests?source_branch=` finds an MR; `detailed_merge_status` is the mergeability; `POST …/pipelines/:id/retry` reruns failed jobs; drafts by a `Draft:` title prefix.
- **No library to adopt.** `@agntn/forges` is the closest (GitHub, GitLab, Gitea and Forgejo threads), but it's young and documents no reruns or resolving. The thin in-house layer stands.

**Capabilities the interface declares** (so callers branch on these, never on a forge's name): `replyInThread`, `resolveThread`, `rerunFailed`, `draft` (`native` or `title-prefix`), `batchLookup`. Where a forge can't resolve a thread, Radar replies "addressed in <sha>" and records it as resolved on its own side.

## 5. Provisioning on Proxmox

Nothing else depends on Proxmox: a node is any machine that can run Node, git and an agent CLI (bare metal, a VM on any hypervisor, a spare laptop, a cloud box). It runs `radar node join <code>` and dials out. Provisioning only saves making the VM by hand.

Later, and optional: `radar machine provision` makes a worker machine from a template, through the Proxmox API with an API token (`PVEAPIToken=user@realm!id=secret`):
1. clone the template;
2. wait for the task;
3. set cores, memory and cloud-init, with a user-data snippet that installs `radar node` and joins with a fresh code;
4. start it.

The template needs a cloud-init drive. Forum reports say cloud-init settings can be ignored on API clones, so test that first. A `Provisioner` interface keeps other hosts (a cloud VM, a container) possible.

## 6. A hub that only hosts: pull request work on worker machines

The goal: the hub keeps the database, the queue, the lead, credentials and every push to the forge, and the agents' work (builds, PR rounds, reviews) can all run on worker machines. Today a PR's ticket can't run on a node: `radar pr` is refused there (`src/cli/dispatch.ts`), so a round can't label, reply or push, and the conductor keeps PR tickets on the hub (`hubOnly` in `src/conductor/conductor.ts`). That rule stays until the steps below are built, and goes with the last of them.

Nothing in the design changes: the node holds no forge credential and never talks to the forge; the hub acts for the run, as the run, after the same checks as for a worker on the hub. Every piece reuses something already built.

| Step | What | How |
|---|---|---|
| 1. Reads | `radar pr show`, `list`, `diff` | Forwarded as `radar show` is (`FORWARDED` in `src/node/hub.ts`), by subcommand: `pr` alone is not forwardable, only the subcommands in a list beside it. They read the hub's last read, so nothing on the node needs the forge. |
| 2. Forge writes | `label`, `reply`, `resolve`, `comment`, `edit`, `rerun`, `ready`, `rerequest`, `skip`, `review` (the reviewer's draft) | Forwarded the same way. The hub runs them with the run's identity from its token (`RADAR_TICKET`, `RADAR_EPOCH`, `RADAR_REMOTE_RUN`), so `acting`, `prPowers` and the policy decide exactly as for a hub worker. `reply`'s and `comment`'s file arguments are read on the node and sent as text (today they read `process.cwd()`). |
| 3. Pushes | `push-rebased`, `push-fast-forward` | The node first pushes its HEAD to the hub's copy of the ticket's branch (`pushBranch`, as `radar done` does) and sends that commit. The hub checks the branch is at that commit, checks it out in a temporary worktree (the helper `finishRemote` uses for the review gate, removed after), and runs `pushPr`/`pushPrFastForward` there, so the lease, the no-WIP check and the repo's pre-push hook run on the hub as now. A rejected lease or hook comes back to the agent as the command's error. |
| 4. The base, fresh | A node's `origin` is the hub's clone, whose `refs/heads/<base>` is the person's local branch, often behind the forge. A rebase on a node (a script role's `git fetch origin +refs/heads/dev:…`) rebases onto that. | The hub serves its forge-tracking refs to nodes in place of its local branches of the same name: its git endpoint answers a fetch of `refs/heads/<b>` with `refs/remotes/<fetch_remote>/<b>` when that exists (a per-request ref namespace, `GIT_NAMESPACE`, kept in step after each hub fetch, under `refs/namespaces/forge/`). The hub fetches the base before answering a node that asks for it (`radar pr` on a node does, before a rebase). Node pushes keep landing on the real `refs/heads/<ticket branch>`. |
| 5. Placement | | `hubOnly` goes. The node's version must already match the hub's, so no capability flag is needed. A PR's ticket still prefers the machine that ran it last (warm checkout). |

What still runs models on the hub when `local` is switched off for work (`radar patch machine local --enabled false`), and is a later step: the lead; the review gate's reviewers (`runRole` from `src/review/gate.ts`, started by `radar node finish-run`); one-shot roles (inbox, ingest, voices, evals). Moving the gate to a node is the next piece after this: it needs a checkout of the branch, which the node that ran the round already has.

Tests: each step adds to `test/node*.test.ts` with two Radar homes (hub and node) in temp dirs and a fake forge: a forwarded `pr label` and `pr reply` act on the fake forge as the run; a forwarded push lands the node's commit on the fake forge with a lease, and a stale lease is refused; a node's `git fetch origin dev` gets the hub's forge-tracking `dev`, not its local branch; an incident replay of a PR round placed on a node that labels, rebases and pushes. Docs: `docs/site/scaling/worker-machine.mdx` gets a "Use this machine only as the host" section (what moves, what stays and why, how to switch `local` off, how many workers to give each machine) and its "What runs where" table loses the PR exception.

## Order and dependencies

Done: the harness registry, then (ahead of the forge, by choice, to test on a second computer sooner) the worker API boundary and `radar node`. What's left, and why in this order:

1. **Node hardening** (section 0), full push errors first (they settle decision 5): then the version check, fencing when cut off, pushing after every commit, explicit repo hooks, machine events for the lead and the machine in `radar now` and `radar peek`, orphaned runs, pool size per machine, the reachability check, the spending limit per run, and log retention. A real second machine is where these first happen, so fix them before the test rather than debug them during it. All scriptable, no new concepts.
2. **The test across real machines**, run from the written list in section 3 ("What the real-machine test must show"). It's the only thing between "built" and "proven" for nodes, and it decides whether anything else needs rework (output offsets, say). Needs the person at the other computer. Placement preferring the last machine lands with it: it only matters once there are two.
3. **Checkout setup and health checks.** It improves this machine too (services per checkout, a health gate, no orphaned containers), and nodes need it before any repo with test services can run there.
4. **Private registries on a node.** Needs 3's install step, and the hub's HTTPS server from `radar hub`.
5. **Herdr tabs on a node; adding a machine from the UI.** Convenience; nothing waits on it.
6. **The forge interface.** Independent of 1–5. GitHub moves behind it first (with an account per repo and Enterprise), then Forgejo and Gitea, then GitLab. Before Forgejo: a live check of its review webhooks and conversation grouping (unconfirmed below).
7. **The long tail of agents.** Independent too. The Claude-shaped adapter with Copilot CLI and Factory Droid, each tested live (a deny, a steer, usage) as Codex was; then the rest one by one.
8. **Proxmox provisioning.**

The usage-limit polling and Codex items under "Next" in the roadmap slot in wherever a harness is next touched.

## Decisions

Resolved by the research:
- **Transport:** nodes dial out over HTTPS long-polling (built; the research said a WebSocket with polling semantics, and long-polling gives the same without the dependency).
- **Git:** nodes push only to the hub (smart HTTP).
- **Framework:** none; SQLite leases.
- **Guardrails:** run on the node.

Decided (2026-11-30):
1. **A harness without a hard veto** runs whatever the person chooses, with a warning wherever it's chosen for a role that changes things. Built (`vetoWarning`).
2. **The harness registry first, then the forge interface.** The forge is abstracted like the harness: the remote's configuration picks the adapter, so any hosted git works the same. (Later the same day, the worker API boundary and `radar node` went ahead of the forge, to test on a second computer sooner.)
3. **TLS on the hub's port, always**, with a self-signed certificate the hub makes once and whose fingerprint the join code carries, so a node pins it at pairing (built). It's secure on any network (a LAN, the internet, Tailscale on top), costs nothing noticeable, and needs no outside service. A person with a real certificate (a reverse proxy, Tailscale's HTTPS) can point the hub at it instead; the join code then pins that.

Decided in the second revision (2026-11-30):
1. **Checkout steps live in Radar's repo settings** on the hub, and may call a script the repo keeps, with a per-machine override. Not a file in the repo: a shared repo (my-app) would carry Radar's config into every teammate's clone and need a PR to change it.
2. **Registries on a node: in-house forwarding on the hub**, with a tarball cache and a run's short-lived token. Not Verdaccio: a second server to run and update.
3. **The first long-tail agents are Copilot CLI and Factory Droid**, through one adapter driven by data: real vetoes, configured per run without touching the person's home. The least urgent step. Cursor CLI waits until its headless hooks are reliable.
4. **A failed setup step costs no attempt, and rules out that machine for that repo**, not the ticket: the ticket is placed elsewhere and the machine's health rechecked later. It waits only when no machine can run it.

5. **Repo hooks on Radar's pushes:** pushes to the hub never run them (they're transport). A hook that fails on a push to the forge keeps its full output. **Pushes to the forge run the repo's hooks, properly** (decided and built 2026-11-30): a hand push showed why they'd been failing. Radar pushed later PRs from the clone's own checkout, so my-app's pre-push tested whatever branch the clone had checked out (there, a stale build in an unrelated app), never the branch being pushed; and it kept three lines of the output. Now every push to the forge runs in a checkout of the branch it pushes (the run's own, or one borrowed from the pool, warm and with its packages, given back clean), with that checkout's `node_modules/.bin` first on PATH, its slot's environment, and 30 minutes for tests, the worker's lease promised past it. A refusal keeps everything it printed (`<home>/logs/push/`), and the error says whether the hook or the remote refused. Still to come: the hook's failure going back to the ticket as a finding, and a per-repo switch if a repo's hooks prove only to repeat CI.
6. **Model credentials and spending on a node** as in section 3: a node's own subscription logins, API keys sent by the hub with each run (later: the hub forwards model traffic, so keys never leave it), and a spending limit per run sent with each assignment. The hub still keeps the total per connection; the per-run limit only bounds what a node cut off from the hub can spend.
7. **A node keeps its logs 14 days** (`nodeLogDays`): long enough to look into last week's run, short enough that a leaked secret doesn't sit on another machine's disk for months.

## What was tested for models (this Mac, pi 1.7.0, OpenRouter)

| Test | Model | Result | Cost |
|---|---|---|---|
| pi adapter: a reply, a tool call, the guard refusing `git push` | `z-ai/glm-5.3-flash` | correct each time, ~2 s | < $0.0002 |
| A full worker on the demo ticket | `deepseek/deepseek-v4.1-flash` | done in 12–17 steps, 20–35 s | $0.0015–0.005 |
| The review gate on pi | `deepseek/deepseek-v4.1-flash` | passed | $0.0009 |
| A custom OpenAI-compatible server in pi's `models.json` | via a custom provider | listed, tool call correct | – |
| A message mid-run (`radar tell`) to a pi worker | `deepseek/deepseek-v4.1-flash` | delivered in 1 s, acted on | < $0.01 |
| Claude Code PostToolUse hook adding context | `haiku` | the agent used it | – |

Not tested: a model running locally (llama.cpp or Ollama isn't installed here).

## Sources (checked 2026-11-30)

- **Harnesses:**
  - ACP: https://agentclientprotocol.com/protocol/overview, https://agentclientprotocol.com/overview/agents, https://agentclientprotocol.com/rfds/v2/overview, https://agentclientprotocol.com/rfds/session-usage
  - Codex: https://learn.chatgpt.com/docs/app-server, https://learn.chatgpt.com/docs/hooks, https://learn.chatgpt.com/docs/non-interactive-mode
  - Gemini CLI: https://geminicli.com/docs/cli/headless/, https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/
- **Remote workers:**
  - Runners: https://docs.github.com/en/enterprise-server@3.13/actions/concepts/runners/communicating-with-self-hosted-runners, https://docs.gitlab.com/ci/runners/long_polling/, https://buildkite.com/docs/agent/self-hosted/configure/job-dispatch, https://forgejo.org/docs/latest/admin/actions/registration/, https://code.forgejo.org/forgejo/runner/issues/1391
  - Agent runners: https://code.claude.com/docs/en/self-hosted-environments, https://developers.openai.com/api/docs/guides/agents-api/environments/self-hosted, https://docs.openhands.dev/usage/architecture/runtime
  - Frameworks and pairing: https://docs.temporal.io/self-hosted-guide, https://tailscale.com/kb/1085/auth-keys
- **Forges:** https://codeberg.org/swagger.v1.json (Forgejo 17.0.0), https://forgejo.org/docs/latest/user/git-cli/agit-support/, https://forgejo.org/docs/latest/user/webhooks/, https://docs.renovatebot.com/modules/platform/forgejo/
- **Proxmox:** https://pve.proxmox.com/wiki/Proxmox_VE_API, https://pve.proxmox.com/wiki/Cloud-Init_Support, https://forum.proxmox.com/threads/create-a-cloud-init-vm-using-api-only.186740/

Second round (checked 2026-11-30):
- **Checkout setup:** https://containers.dev/implementors/json_reference/, https://www.conductor.build/docs/reference/scripts, https://www.conductor.build/docs/reference/environment-variables, https://docs.github.com/en/copilot/how-tos/use-copilot-agents/coding-agent/customize-the-agent-environment, https://learn.chatgpt.com/docs/environments/cloud-environment, https://docs.docker.com/compose/how-tos/project-name/, https://docs.docker.com/reference/cli/docker/compose/up/
- **Registries:** https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-npm-registry, https://docs.npmjs.com/cli/v11/configuring-npm/npmrc, https://verdaccio.org/docs/uplinks, https://git-scm.com/docs/gitcredentials
- **Agents:** https://antigravity.google/docs/hooks.md, https://geminicli.com/docs/hooks/reference/, https://docs.github.com/en/copilot/reference/hooks-configuration, https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference, https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/use-byok-models, https://docs.factory.com/cli/configuration/hooks-guide, https://docs.factory.com/cli/droid-exec/overview, https://goose-docs.ai/docs/guides/context-engineering/hooks/, https://opencode.ai/v1/docs/plugins.md, https://opencode.ai/docs/config/, https://qwenlm.github.io/qwen-code-docs/en/users/features/hooks/, https://www.kimi.com/code/docs/en/kimi-code-cli/customization/hooks.html, https://kiro.dev/docs/cli/v3/hooks, https://docs.cline.bot/customization/hooks.md, https://ampcode.com/permissions, https://agentclientprotocol.com/announcements/acp-v2-draft, https://agentclientprotocol.com/rfds/v2/prompt, https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode
- **Forges:** https://docs.gitea.com/usage/webhooks, https://github.com/go-gitea/gitea/pull/36441, https://forgejo.org/2026-10-release-v17-0/, https://docs.gitlab.com/api/discussions/, https://docs.gitlab.com/api/merge_requests/, https://docs.gitlab.com/api/pipelines/, https://cli.github.com/manual/gh_auth_token, https://cli.github.com/manual/gh_help_environment

Not confirmed (check live before building on it):
- Forgejo's review webhook events, and whether its UI groups same-line comments into one conversation.
- Whether Gitea's resolve answers 204 or the comment; whether Forgejo 18 adds resolve or reply.
- GitLab: setting draft through the API (a `draft` field) rather than the title prefix; token scopes.
- Copilot CLI: an effort flag; steering in headless mode. Droid: whether its own-model settings can be passed per run.
- OpenCode: whether a plugin can steer; usage in its JSON; whether the subagent bypass is fixed.
- Antigravity CLI: API-key auth, and any way to set its hooks without a file in the checkout.
- Qwen, Kimi, Kiro, Crush, Cline: whether hooks fire in headless mode, and per-run configuration.
- Whether any agent routes its shell and edits through ACP's client `terminal` and `fs` methods (a possible choke point).
- Conductor's behaviour when a setup script fails or times out (not documented).
