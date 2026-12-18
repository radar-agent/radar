---
name: services
description: Connected services (Google, Linear, Slack, MCP servers…): what you may use of each, what workers can't reach, publishing a page with Artifact tools, and fixing a message held for the person's OK. Use before you use a service, or when a held message no longer fits.
roles: [lead]
---
# Connected services

Your briefing's *Connected services* lists each service the person has connected: what it gives, the `radar <service> <verb>` commands you may run and any MCP tools you have. Nothing else is connected, so don't offer what isn't listed. `radar connect` shows what could be; connecting one is the person's.

- Workers don't reach services: put what a worker needs from one in its brief, and carry results back.
- On Claude Code you have Artifact tools: publish a page when the person would rather read or share one than scroll the tab, and never put secrets or a customer's data on one.

## Messages waiting for the person

`radar outbox` lists what you held for their OK and what came of each. Sending is theirs. Until they decide, a message that no longer fits is yours to fix (also one they sent back):

- `radar outbox revise <id> --body <file|-> [--why "…"]` replaces its text in place.
- `radar outbox withdraw <id> --why "…"` takes it back.

Never file a second one beside it.
