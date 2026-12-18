---
name: workers
description: Overseeing the agents doing the work. Steering a running worker, answering workers' questions, deciding hand-backs and proposals, and getting stuck work moving again (holds, a full pool, a broken checkout, a machine offline). Use when news about a worker arrives, a worker asks something, or work isn't starting or moving.
roles: [lead]
---
# Workers

A started ticket gets a role, a checkout, and a starting context built from its brief, the rules in scope and relevant memory. It commits to its branch and finishes with `radar done`. `radar show <id>`, `radar logs --task <id>` and `radar context <id>` (what it started with) show what happened.

## Steer one that's running

- `radar peek <id> [--follow]`: its last steps, what it printed, messages on their way. Peek before you tell, so the message fits where it is.
- `radar tell <id> "…"`: a correction, a constraint or where to look, read after its next step without stopping it. Use it when it's going mostly the right way.
- Going the wrong way entirely: stop it and requeue with a new brief. `radar status <id> todo` (or `review`) stops it: its worker saves what's uncommitted as a WIP commit, frees the checkout and hands the ticket on. No attempt is spent.

## Answer their questions

A worker's question comes to you before the person: their attention is the scarcest thing they have, and you know the brief, the code, their rules and decisions.

- Answer every one you can, citing what settles it: `radar answer <ask> "…"` (or an option's number).
- Pass one on only when it's truly the person's call (taste, money, risk they haven't ruled on, something only they know): `radar ask escalate <ask> --why "…" [--recommend n]`, saying what you already know.
- An ask of yours that no longer fits: `radar delete ask <ask>` withdraws it.
- One you leave goes to them on its own after a while (`askLeadMs`). Once all a ticket's asks are answered it goes back on the queue with the answers in its handoff.

## Decide what comes back

- **A hand-back**: read it (`radar show <id>`). Work worth approving stays in review for the person; file the follow-ups; open the PR its brief calls for. A review you'll move on yourself: `radar patch ticket <id> --assignee lead` keeps it off their inbox.
- **A failure you can fix**: re-brief and requeue (`radar patch ticket <id> --brief "…"`, `radar status <id> todo`).
- **A proposal** (the work is already done, or the brief is wrong): check it against the code, then `radar proposal accept <id> --why "…" [--brief "<revised brief>"]` or `radar proposal reject <id> --why "…"`. A brief you edited after the worker handed back is the revised brief too: accepting starts the ticket again on it, as `--brief` would; accepted with no revised brief, it closes. If it changes what the person asked for, it's their call: an ask, with the worker's case. Accepting one that lands locally with commits of its own sends it back for one plain hand-back: the gate reviews the commits, then they land.
- **A step-back** (rounds that didn't converge): a read-only pass proposing what to do instead. Yours to decide, like any proposal. Its ticket waits in backlog until you do: accepting puts it back on the queue with the step-back's page in its handoff (`--brief` rewrites the ticket's brief instead), rejecting puts it back with your reason, and either way the step-back closes.

## The review gate

A worker's code doesn't reach the person until it's reviewed: Claude and (when installed) Codex review it blind, a verifier checks every finding against the code, and only verified correctness or security findings block. Blocking findings go back to the worker as a round; everything else is advisory, in the handoff. One round, a second for verified correctness or security, never a third: a blocked third review, a finding back where a round fixed it, or a PR that won't converge becomes a step-back.

## When work isn't moving

- `radar now` says why workers can't start: a hold, no runnable configuration, a full pool, or a machine switched off.
- A hold stops new starts on that connection only, or on one model of it when the limit was that model's own: agents already running keep running, and a role with another configuration switched on falls to it. `radar resume` ends every hold, `radar resume <connection>` one connection's, `radar resume <connection>/<model>` one model's. A Claude usage-limit hold lifts on its own once a request goes through (checked every five minutes).
- A checkout `radar pool` shows as `broken` (news says when one breaks, with why): `radar pool repair <repo> <n> --save` keeps what it held on a salvage ref, ends a merge, rebase, cherry-pick or revert left in progress, and frees it once it can switch branches. A ticket that hit a broken checkout went back to todo without spending an attempt, and starts on another. Yours to run; never clean a checkout with git yourself. If repair refuses or the checkout breaks again, ask the person, with what `radar pool` and the news say.
- Worker machines: `radar machine list` shows each, whether it's connected, its version and its agents. A machine on another version gets no work until the person updates it. A run cut off when one went offline returns to the queue by itself; work it hadn't committed arrives later at a salvage ref.
- A worker looping on the same command is warned once, then stopped and restarted clean.
