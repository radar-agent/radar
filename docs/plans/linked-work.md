# Plan: following work from a customer's request to their answer

Status (2026-12-19): proposed. Step 1 is being built on the `trackers` module (`src/trackers/`); the rest waits for review. Builds on `docs/plans/trackers.md`, whose step 2 this extends.

## The problem

A customer's request crosses several systems before they get an answer. In one team's setup today:

1. A customer writes in on Intercom (a **conversation**).
2. Support files a CX issue in Linear for it (a **case**).
3. Engineering splits the case into ELE issues (**work items**), one or more.
4. Radar does each work item as one or more tickets, and opens a GitHub PR for each (a **change**).
5. Each PR merges and is deployed. Linear's GitHub integration moves each ELE issue as its PR does, and Linear's releases record the deploy (a **release**).
6. Once every ELE issue under the case is deployed, the CX issue is done.
7. Someone answers the customer on the Intercom conversation.

Radar sees only steps 4 and 5 today, and links each ticket to at most one issue. It can't see that a ticket serves a customer, can't close a case at the right time, and can't tell anyone the customer is waiting on an answer. Other teams have the same steps with other tools: email or Slack for the conversation, Zendesk or a Jira project for the case, GitHub issues or Jira for the work, GitLab for the change, a deploy tool for the release. The design has to work with any of them, and with any step missing.

## The idea

The same shape fits work that never leaves Radar. The person asks Radar for a feature in chat (the conversation); Radar files an epic for it (the case) and tickets under it (the work items); the tickets' PRs merge and deploy; the epic is done; Radar tells the person. Teams differ in which system holds each step, and in what happens between steps. So the design fixes the model and leaves the steps to configuration:

- **Records.** Anything that work relates to, named by `(service, key)`: `linear:ENG-130`, `intercom:2190`, `github:acme/app#55`, and Radar's own, `radar:rd-k2m9xq` (a ticket or epic) or `radar:chat` (a conversation with the person). Each record has a **kind**, which is its place in the flow, and a **state** in Radar's words.
- **Sources.** One adapter per service that holds records. It reads a record (its title, text, state, and the records it's related to) and, where it can, files one, moves it, comments on it, or relates it to another. Radar's own tickets are a source like any other, so a team with no tracker uses the same flow with everything held in Radar. Swapping Linear for Jira, or Intercom for email, means writing a source. Nothing else changes.
- **Links.** The only thing Radar stores about the chain: which of its tickets work on which records, and how. Relations between records stay in the systems that hold them, and Radar reads them when it needs them.
- **The flow is a workflow.** What happens between steps (when a work item moves, when a case counts as resolved, who drafts the answer and who approves it) is a workflow in the workflow language (`docs/plans/workflow-language.md`), not code. Records changing state are typed events; moving, commenting, filing and drafting an answer are node types. Radar ships a default workflow for work that stays in Radar, and a team writes or edits its own, as the person would for their Intercom, Linear and GitHub setup.

### Kinds

| Kind | What it is | Examples |
|---|---|---|
| `conversation` | Where someone asked, and where they get their answer | The person's chat with Radar, an Intercom conversation, an email thread, a Slack thread |
| `case` | The request as the team tracks it, until it's answered | A Radar epic, a CX issue in Linear, a Zendesk ticket |
| `work-item` | One piece of work the team tracks | A Radar ticket, an ELE issue in Linear, a GitHub issue, a Jira story |
| `change` | Code that does the work | A pull request (the forge already follows these) |
| `release` | When changes reached the people who use them | A Linear release, a GitHub release, a deploy |

A source says which kinds it holds, and a team can set the kind for part of a source: in Linear, issues in the CX team are cases and issues in ELE are work items (`radar tracker kind linear CX case`). The default for a tracker's issues is `work-item`.

### States

Every source maps its own states onto Radar's: `open`, `started`, `review`, `done`, `deployed`, `cancelled`. A source that can tell when work is deployed (a Linear issue in a release, or in a state the team named for it) says `deployed`. A source that can't never says it, and for its records `done` is as far as they go.

### Links

A link is `(ticket, service, key, kind, role)`. The role says what the ticket's work does for the record:

- **finishes**: the work is the record, or the last of it. Several tickets can finish one work item between them (a task broken into smaller pieces). Its PR says "Closes ENG-130" only when it's the last open one; the others say "Part of".
- **part-of**: the work is part of something bigger that closes on its own rule (a case, or an issue with children). Its PR names it with "Part of" and never closes it.
- **context**: the work reads it and doesn't change it. A conversation the work came from, an earlier case, a design document. Its PR doesn't name it.

A ticket can link any number of records, from any sources: a ticket can finish ENG-130 and be part of CX-12, with the Intercom conversation as context.

## The workflow

### What it's built from

- **Events.** When the sync job sees a linked record change state, it records `record_state` in Radar's log (service, key, kind, the old and new state, the tickets linked to it), and the workflow language reads it as the typed event `record.state`. Radar's own records give the same event from what already happens: a ticket done, an epic's last child done, a PR merged.
- **Pure nodes** that read: `records/settled` (whether every work item under a case is finished: its children in its own source and any record a ticket links as part of it, deployed where the source tracks deploys), `records/linked` (a record's links, by kind and role).
- **Action nodes**: `records/move`, `records/comment`, `records/file`, `records/relate`, each through the record's source and only if the source can. Drafting the answer is the conversation's source's: a reply on Intercom or by email is held in the outbox for the person's OK, as every reply that appears as the person is today (`src/services/outbox.ts`); for Radar's own chat, it's news to the lead.
- **Agent nodes** for what needs judgment, as anywhere in the language: the lead drafting the answer from what was done.

### The default

For work that stays in Radar: a request in chat becomes an epic with tickets under it; when the last ticket's work is done, the epic is done, and the lead tells the person what was done and where. That's what the lead does by hand today. As a workflow, it's measured, and the person can change it.

### A team's own

The person's setup, written as a workflow: on a new Intercom conversation linked to a CX issue, wait for the CX issue's work items; when `records/settled` says every ELE issue under it is deployed, move the CX issue to done and have the lead draft the reply on the conversation, which waits in the inbox for the person's OK. Linear's own GitHub integration moves the ELE issues as their PRs open, merge and deploy, so this workflow moves none of them: it only reads. Another team writes it with email and Jira.

### What stays fixed

Some rules aren't the workflow's to change, because they keep the records true whatever the flow:

- One filer at a time per ticket, and no second issue for a ticket that has one.
- A PR closes a work item only when it's the last open ticket finishing it.
- Radar never says work was deployed: only a source does.
- Radar's ids never go into another service.

Today's moves (a work item to In Review when its PR opens and to Done when it merges, a parent closed once its children are) stay in code as the default until the workflow runs them, as the development loop does (`docs/plans/workflow-language.md`, "The development loop as a workflow"): first in shadow, then live. A repo whose tracker moves its own issues turns them off (`radar tracker set <repo> --moves tracker`).

## What each agent sees and may do

- **The lead** sees the chain for a ticket or a record: `radar issue <ticket>` reads each linked record and what it's related to, so it shows "Intercom conversation with Dana → CX-12 (open) → ENG-130 (deployed), ENG-131 (in review, acme/app#55)". The ticket's page shows the same. The lead links, files and unlinks records; filing goes where the repo's and the stream's tracker settings say.
- **Workers** get their ticket's linked records in their brief when they start: each one's title, kind, state and description, and its latest comments. A worker can read them again with `radar issue`. A worker may comment on a record linked to its own ticket, through Radar's credential (`radar issue comment <key> "…"`), and on no other: the policy engine refuses it, and the command checks again. A comment goes through the outbound check, so Radar's ids never reach a tracker. Filing, linking and moving stay the lead's.
- **The person** approves every answer to a customer, in the inbox.

## How it fits the modules

- **The contract and the point are core** (`src/records/`: `Record`, `RecordSource`, `RECORD_SOURCES`), because more than one module fills it and the core reads it (a ticket's facts, a worker's brief). It's in the domain layer, with Radar's own tickets as the first source.
- **Sources are filled by whichever module holds the service.** The `trackers` module fills it with Linear (and later GitHub issues, Jira). The `services` module fills it with Intercom (conversations), and later email. Neither imports the other: they meet at the point.
- **Links, the sync job, what PRs say, the event type and the node types are the `trackers` module's.** Remove it and tickets have no links, PRs open as written, the sources go unread, and a workflow using its nodes says which node types are missing, as for any removed module.
- **Nothing branches on a service's name.** A source says what it can do (its kinds, whether it can tell deploys, whether it can file, move or comment), and the nodes ask it.

## What's built in step 1

The step that's being built now (`trackers` module), because the duplicate issues and the issue layout need the same table changes:

- Links in place of a ticket's one issue: `(ticket, service, key, kind, role)`, with today's links moved over as `work-item` that `finishes` (or `part-of`, for an issue with children).
- **One filer at a time.** Filing or linking a ticket's issue first claims the ticket, so the conductor and the lead can't both file one. The conductor files only for work that has gone 5 minutes without an issue, so the lead's own `radar new --issue …` goes first. A ticket that already has an issue isn't given another. When an issue Radar filed is replaced by one the lead links, Radar marks its own as a duplicate of the new one.
- **Where new issues go**, per stream as well as per repo: a stream's project, milestone and labels win over its repo's (`radar tracker set --stream <name> …`).
- **The issue's layout**: a summary for people, what done looks like as a checklist, and the worker's brief in a collapsed Agent notes section. Each source writes the collapsed section its own way.
- **Closing when the last ticket is done**, and `--moves tracker` for repos whose tracker moves its own issues.
- **Workers read and comment** on their own ticket's linked records.

## Order

1. Step 1, above, on today's Linear adapter, with the contract shaped so it moves to core unchanged.
2. The contract and point in core, with Radar's own tickets and Linear as the first sources; `radar tracker kind`; reading the chain.
3. The `record.state` event and the `records/*` node types; the default workflow for work that stays in Radar; today's moves in shadow beside it.
4. Intercom as a conversation source in the `services` module, so a conversation link reads its transcript and the answer is drafted on it. Then the person's own workflow, written with them.
5. Other sources: GitHub issues, Jira, email threads.

## Open questions

- **Deploys outside the tracker.** A team whose tracker doesn't record deploys has no `deployed` state. A deploy source (GitHub deployments, a deploy tool's webhook) would be a `release` source, and work items in it count as deployed. Not designed further until a team needs it.
- **Who files the case.** Today a person or the lead does, from the conversation. Radar filing a case from an incoming conversation is the inbound plan's (`docs/plans/inbound.md`).
- **Polling.** Waiting cases and the chain are read on demand and hourly, which is enough for one team. Webhooks from the sources come later, if the reads cost too much.
