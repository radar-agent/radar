# Plan: Radar on your phone

Status (2026-11-30): notes and a proposal, nothing built.

## What the phone is for

A pared-down Radar, for when you're away from the desk:
- **Talk with the lead**: send a message, read its replies, see what it did about them.
- **The inbox**: answer questions, approve or decline proposals and asks, dismiss what's done.
- **The work**: what's running, what's waiting on you, what finished; a worker's last steps and its diff; `radar tell`.

Not for: setting up models, repos, machines or rules. Those stay on the desktop UI.

## Patterns worth adopting

From a survey of mobile companions for coding agents:
- **Rich views stay on the host.** The phone reads transcripts, diffs and files from the machine itself, over the same connection it already trusts; no third party ever holds code or conversations.
- **Every agent's events normalized into a few kinds**: approval required, task complete, session started, tool running, tool finished.
- **An inbox in three columns: Needs you, Working, Done.** A finished item stays in Done for a few minutes; anything older than a few hours archives itself; an approval stays until it's answered or times out.
- **Pushes with little in them, encrypted end to end.** A push carries at most a line of the prompt, the reply or the command, sealed with a key the phone got at pairing; whatever relays it sees only IDs, kinds and timestamps. A decision is sealed to one approval, so it can't be replayed onto another.
- **Quiet when you're at the desk**: pushes go silent while you're active at the computer, and a per-machine rate limit stops floods.
- **Sending into a running agent only when its screen still matches what the phone showed**; otherwise nothing is sent.
- **Usage limits polled before they're hit**: per account, every minute or so, from each provider's own rate-limit surface; the fullest window shown at a glance.
- **Scripts can reach the phone**: a notification (best effort, or confirmed), a question that blocks until you answer, and a live progress row for a long job.
- **Pairing by QR**: one scan sets up the connection, pins the host's key and authorizes the phone; a changed host key stops everything until you accept it. Revoking a phone is one command.
- **Lock-screen live updates, widgets, a watch app**: approvals from the lock screen and the wrist.

## What Radar already has

- The inbox, asks, proposals, holds and the lead's news (`src/lead/wake.ts`), served by the web UI's API with live updates.
- **Typing into the lead safely**: `LeadWaker` types into the lead's Herdr pane only when the agent is idle and the input line holds no draft of yours.
- The lead's transcript, read live (`src/lead/fallback.ts`, `sessionFile` per harness), and each worker's steps and output (`radar peek`, the ticket page).
- A token-guarded API, and a pinned-certificate design for reaching the lead from other machines ([machines.md](machines.md), decision 3).

## Proposal

1. **A phone layout of the web UI, installable (a PWA).** Three tabs: Lead, Inbox, Work. It reuses the API and the live-update stream, and needs no app store. Add-to-home-screen gives it an icon and, on iOS 16.4+, pushes.
2. **Reach it the same way a worker machine reaches the lead**: TLS on the lead's port with the certificate pinned at pairing, or Tailscale. Pair the phone with a QR from `radar phone add` (the URL, the certificate fingerprint and a one-time code traded for a device token, revocable with `radar phone revoke`).
3. **Pushes through Web Push.** Its payloads are encrypted end to end between Radar and the browser (RFC 8291): Apple's and Google's push services see only ciphertext, so Radar needs no relay server of its own. Keep pushes small all the same: the item's kind, its ticket, a line of text.
4. **What pushes**: something needs you (a question, an ask, a proposal, a parked ticket, a hold), a ticket reached review or landed, the lead replied to a message you sent from the phone. Not tool calls. Silent while you're active at the desk (a UI or lead keystroke in the last few minutes), and rate-limited.
5. **Message the lead from the phone** through the inbox's existing path: the message becomes an item the lead's prompt hook delivers, and `LeadWaker` types a nudge only when the lead is idle with no draft. The reply comes back from the lead's transcript. Later, a lead that runs headless with streamed input (Claude Code's `--input-format stream-json`) removes the typing altogether.
6. **Decisions bound to one item**: every approve, decline or answer carries the item's id and version, so a stale notification can't decide something that has since changed (the inbox's equivalent of a claim's epoch).
7. **Later, native**: lock-screen live updates (running workers, the next thing that needs you), a widget, a watch complication. Only if the PWA proves too limited.

## Useful beyond the phone

These go on the roadmap on their own merits:
- **Usage limits before they're hit.** Poll each connection's rate-limit windows (Codex's app-server reports them; others where they expose them) and hold or fall through before a run fails, not after. Show the fullest window per connection on the Models page and in the lead's brief. (`Supports.rateLimits` is already declared per harness.)
- **Native hooks for the long tail.** Many agents have their own hook systems that can refuse a tool call (Gemini CLI, Cursor, Copilot CLI, Factory Droid, Goose, Kimi, Qwen, OpenCode plugins…). A data-driven "hook adapter" (where the agent's hook config goes, its payload and deny format) may cover the long tail better than ACP, whose veto is advisory.
- **`radar notify`, a blocking `radar ask --wait`, and progress rows** (`radar job start|update|end`) for workers and scripts: a long test run or migration shows as live progress on the ticket.
- **Herdr status for Radar's own panes.** Herdr shows agent state (blocked, working, done) from an agent's own report. Radar's headless workers could report theirs, so Herdr's sidebar, and any tool that reads it, shows Radar's workers correctly.
- **Codex's shared daemon.** Since 0.157, Codex can run sessions inside one shared app-server daemon (`features.daemon_auto_start`). Radar's headless `codex exec` runs worked, but check two Codex workers at once.
- **Loopback isn't a trust boundary on a shared machine.** A local server should refuse connections from other users. Radar's UI already requires a token; keep it that way for every local endpoint, the hook included.

## Open questions

1. A PWA first, or straight to a native app (lock-screen updates and the watch need native)?
2. Does the phone talk to the lead's port directly (pinned TLS, Tailscale), or through a relay for people without either? A relay would only ever carry sealed payloads.
