# Plan: Slack, Intercom, and the loop from a customer's report to a shipped fix

Status (2026-12-07): steps 1 and 2 built, except cases: Slack in and out with approvals (grants and the outbox), Intercom read with redaction and the data-use gate, the triager over both, and Intercom replies after the person's yes (moved up from step 4) with internal notes sent at once. Next: cases (step 4), the Datadog preset, then the loop.

## What we want

Radar hears what people ask for and what customers run into, and carries it through to a fix, with the person deciding only what's theirs to decide:

- **Slack, both ways.** The person drives Radar from Slack as they do from its tab. Other people's requests ("can Radar look at…", an action item in a thread) reach the lead as requests to weigh, never as direction. Radar posts back: answers, progress on what was asked, the inbox's questions.
- **Intercom, read.** New customer conversations are read as they come in. Promises made to customers become commitments; a problem customers are having becomes a **case**, and several reports of the same problem become one case.
- **The whole loop on a case.** Flag it, research it (Datadog's logs, metrics and traces, the code, Linear), propose a fix, file it in Linear, build it, open the PR, and close it out: the Linear issue updated, the Slack thread told, and a reply to the customer drafted for the person to send.

## What's there already

Most of the loop is pieces Radar has; what's missing is the two channels, the case that ties a report to its fix, and writes with approvals.

- **Sources** (`src/services/service.ts`): a service's polls run in the conductor's loop in batches, inside the person's hours, keeping their place in `job_runs`. Google Drive's meeting notes use this.
- **Extraction** (`src/ingest/ingest.ts`, the ingest module): a text in, one run of the ingester role with a reply of a set shape (`src/harness/reply.ts`), commitments, decisions and beliefs out, each citing the line it came from. Meetings use this; a Slack thread or an Intercom conversation is the same shape.
- **Commitments** (`src/memory/commitments.ts`) with owners and due dates, and the clock that wakes the lead before one comes due.
- **Linear**, through Linear's MCP server, for the lead (`src/services/linear/`). **Any MCP server** for the roles it names (`src/services/custom.ts`), so Datadog's server can go to the researcher today, read-only enforced by the hook.
- **The lead's news, the inbox, proposals** (`canQueue`), research tickets, the review gate, PRs and the outbound check that keeps Radar's ids out of what's pushed.
- **Drafts in the person's voice** (`radar write --kind intercom`), with the support channel's guide.
- **Data use per configuration** (`src/harness/data-use.ts`): whether a provider may train on what a configuration sends it.

## The design

### 1. Slack: Radar's own app, its own voice

Slack's hosted MCP server (`mcp.slack.com`) signs in as the person, with their user token, so everything sent through it appears as them. Decision 4 of services.md stands: Radar speaks as itself, with a bot token from an app each workspace creates from Radar's manifest (`radar connect slack`, as services.md section 5 describes). The service calls Slack's Web API with `fetch`; no SDK.

- **In, by polling** (every minute inside the person's hours, faster when a thread Radar is in is live): DMs to Radar, messages that mention it, and replies in threads it posted in. An app a workspace makes for itself is exempt from the 2025 limits Slack put on `conversations.history` for apps distributed outside its marketplace. Socket Mode (instant, no polling) comes later, in its own Herdr tab, which keeps the no-daemons rule.
- **Who's talking decides what it is.**
  - **The person** (their Slack user id, on the `me` note): a DM to Radar is the person talking to the lead. It reaches the lead's tab the way the web UI's messages do (`deliverToLead`), and Radar's answer goes back to the DM.
  - **Anyone else**: a **request**. It's recorded with who asked and the message's link, and the lead hears it as news. The lead weighs it like a proposal: queue a ticket, add a commitment, answer, or decline with a reason. Nobody but the person sets direction (AGENTS.md, "the person").
- **Out**: a reply in the thread a request came from, a DM to the person (asks, PRs ready, escalations, commitments coming due), a post in a channel. Each is a write action with a grant (section 6).
- **Untrusted text.** A message is someone else's words. It reaches an agent quoted as data, and the agents that read it have no way to write anywhere except through Radar's gated actions.

### 2. Intercom: customers' conversations, read

- **A source** with an access token from a private app in Intercom's Developer Hub (`INTERCOM_TOKEN` in the vault): it searches conversations updated since its cursor (`POST /conversations/search`) and keeps each one as a source, hashed by content, so only new parts are read again.
- **Intercom's hosted MCP server** (`mcp.intercom.com`, US workspaces only) is optional, for the lead's and the researcher's own lookups (`search_conversations`, `get_contact`).
- **Customer data stays where the person allows.**
  - Before any model sees a conversation, emails, phone numbers and the like are redacted (`src/lib/redact.ts`). The customer is named by their Intercom id and company.
  - Only configurations whose provider doesn't train on what it's sent read Intercom text; on others the step waits and says why.
  - The source can be limited to the person's hours (decision 6 of services.md already names Intercom).
- **Replies to customers are drafts.** The writer drafts in the person's voice; the person sends it, from Intercom or with one click on the inbox item. Radar never replies to a customer on its own; a reply would appear as the person (services.md, decision 3).

### 3. Triage: one pass over what came in

New Slack requests and Intercom conversations go through one run with a reply of a set shape (a `triager` role, like the ingester; on a cheap configuration), in batches, never inside the conductor's loop. For each item it returns one of:

- **an action item**: a commitment, owned by Radar or a named person, with its due date when one was said, quoting the line;
- **a request for Radar**: a proposal ticket in backlog, for the lead to queue or decline;
- **a customer problem**: a new case, or the open case it belongs to (judged against open cases' summaries, citing why it's the same);
- **nothing to do**: kept as read.

Radar writes the records itself and keeps only items whose quote is in the text, as the ingester does.

### 4. Cases: one report's way to a fix

A **case** (`cs-…`, a `cases` table) is a customer problem and everything done about it:

- what's wrong, in a line; its severity; the conversations and threads reporting it, with how many customers;
- its stage: `new → researching → proposed → filed → fixing → shipped → closed` (or `declined`, with why);
- what it's linked to: its research ticket, its Linear issue, its fix tickets and PRs, its reply drafts.

Each stage is an event, so the lead hears it, the inbox shows what needs the person, and a case has a page in the web UI (and `radar case show`) with its timeline.

### 5. The loop, and who decides each step

| Stage | What happens | Default |
|---|---|---|
| Flag | A new case: the lead hears it; a severe one is also in the inbox at once | auto |
| Research | A read-only researcher ticket: the redacted conversations, the repo, Datadog (read-only toolsets) and Linear. It returns what's happening, the evidence (log queries, traces, the lines of code), a suspected cause, a proposed fix and how sure it is | the lead queues it |
| Propose | The finding goes on the case; the lead decides whether it's worth fixing now | the lead |
| File | A Linear issue in the repo's team (trackers.md step 2), linking the case's evidence; the fix ticket carries the issue | ask first, while Radar files as the person (see below) |
| Fix | A coder ticket on the issue: the review gate, the PR without Radar's ids, shepherded to merge | as any ticket |
| Close | When the PR merges: the Linear issue updated, the Slack thread told, a reply drafted for each customer on the case | issue and Slack: per grant; replies: always the person |

The person can raise or lower each default per case or for every case, the way a stream's autonomy works.

Linear's API key is the person's, so an issue Radar files appears as theirs. Until Radar has its own Linear identity (an OAuth app acting as itself, `actor=app`), filing is "ask first": an inbox item with the issue's text, one click to file.

### 6. Writes, grants and approvals (services.md step 6, the part this needs)

- **Every write is an action** with a grant per role: `auto`, `ask` or `never`. Defaults follow services.md decision 3: a DM to the person is auto; anything other people see is ask; anything that would appear as the person is always ask, and the person can't set it lower.
- **Ask** makes an inbox item with the exact payload ("Post this in #support's thread?"), sent as is on yes, edited and sent, or dropped. The same item shape as drafts today.
- **Every call is an event** (`service_call`), with who asked, what was sent and the outcome.
- **Subscriptions wait.** The defaults above live in each service, visible on its Services page; an editor for "when X, do Y" is a later step.

### 7. Datadog

A preset like Notion's (`radar mcp add datadog`): Datadog's remote MCP server for the researcher and the lead, read-only by its toolsets (`?toolsets=…`) and by the hook. It signs in with two headers (an API key and an application key), so a custom server's single `secret` becomes a list of headers, each from the vault. Datadog's site picks the host (US1, EU1 and the others).

## Order

Each release is usable on its own.

1. **Slack in and out, with approvals.** The connect flow and manifest; the person's DMs reach the lead and its answers come back; other people's requests reach the lead as news; DMs to the person on asks, ready PRs and escalations; replies and channel posts through ask-first approvals. Grants and the approval inbox item come with it.
2. **Intercom read, triage and cases.** The Intercom source with redaction and the data-use gate; the triager over Slack requests and Intercom conversations; commitments and cases from it; the case page; the Datadog preset with header lists.
3. **The loop.** Research tickets on cases; trackers.md step 2 (a ticket's issue, `radar issue show`), then filing from a case; the close-out (Linear, the Slack thread, reply drafts); case autonomy.
4. **Later.** Socket Mode; the subscriptions editor; Slack's Home tab mirroring the inbox; Radar's own Linear identity; Intercom replies sent by Radar after the person's yes.

## Decisions to make

- **Slack inbound: polling first, Socket Mode later?** Polling is simpler and needs no public URL or long connection; it answers within a minute.
- **Who may direct Radar from Slack.** Proposed: only the person; everyone else's messages are requests the lead weighs. Teammates who may queue work directly would be a list the person keeps.
- **Where cases live.** Proposed: in Radar, linked to Linear issues, since many customer reports never become an issue. The alternative is a Linear issue per case from the start.
- **The research step's model.** Customer text goes only to configurations that don't train on it; is that the rule, or the person's choice per connection?

## Still to check

- Slack: which scopes the manifest needs for DMs, mentions and threads (`im:history`, `app_mentions:read`, `channels:history`, `chat:write`), and the poll budget per workspace.
- Intercom: the search API's filter on `updated_at` and its page size; whether the hosted MCP server takes the same token; EU workspaces.
- Datadog: the header names and the remote server's path (it's under `/api/unstable/` today), and which sites it supports.
- Linear: an OAuth app that files as Radar (`actor=app`), and what that needs from a workspace admin.
