# Plan: from a customer's request to merged work, with the whole web of work in Linear

Status (2026-12-22): steps 1 to 4 built (the writer in `src/stories/`; placement and cases in `src/trackers/place.ts`, `src/trackers/issues.ts` and `src/trackers/sync.ts`; the `customer-request` starter in `src/flows/starters.ts`). Not yet run on real conversations; the backfill (`radar tracker place --all`) waits for the person to read its dry run. Still open: the conversation linked to its case as a record (today the case's story carries its link), and Radar's own case epic closing when its work has (its issue already does). Builds on `docs/plans/ticket-stories.md` (the story and its sync), `docs/plans/linked-work.md` (records, kinds and links across services), `docs/plans/inbound.md` (Intercom read and triaged) and `docs/plans/workflow-language.md` (the graph it all runs on).

## What we want

One workflow carries a customer's request from their Intercom conversation to merged pull requests, and anyone can follow all of it in Linear without access to Radar:

1. A customer writes in on Intercom.
2. Radar triages the conversation: a **bug**, a **feature request**, or **something else** (a question, a how-to, a complaint that needs an answer, not code).
3. It investigates, by kind:
   - **Bug**: a root-cause analysis. Logs, traces, the code, past issues. What's wrong, why, how sure, and a proposed fix.
   - **Feature request**: what the system already does toward it, how competitors handle it, and what good practice for this kind of thing is. Options with a recommendation.
   - **Something else**: research the answer (docs, the system, past conversations), and draft a reply. The reply waits for the person's OK, like every reply to a customer. Nothing is filed.
4. For a bug or a feature, Radar files one **CX issue** that holds the customer's whole ask: who asked, what they need, what was found, what's proposed.
5. A planning pass breaks the ask into **ENG issues** that can each be built, as sub-issues of the CX issue.
6. Each ENG issue runs through the development workflow automatically, to a pull request and a merge.
7. When every ENG issue under it is done, the CX issue is done, and a reply to the customer is drafted for the person's OK.

Everything Radar knows about the work shows in Linear: each issue's description is its current story, its comments are the trail of evidence, and its project, milestone, labels, parent and blockers are set and kept right as the work changes.

## What exists, and what's missing

| Step | There | Missing |
|---|---|---|
| Intercom in | Conversations read, redacted, kept once (`src/services/intercom/`); the typed event `service.inbound` starts a workflow (`src/ingest/event-types.ts`) | |
| Triage | The triager role sorts messages into requests, problems and commitments, as one batch per pass (`src/ingest/inbound.ts`) | A per-conversation triage as a workflow node with typed results (`bug`, `feature`, `other`, `noise`). A `core/agent` node with declared outcomes does this today; the starter supplies its brief |
| Investigate | Research tickets (`core/agent`, stage `research`); Datadog and other MCP servers for the researcher | A brief per kind (RCA, feature research, an answer), in the starter |
| Reply to the customer | Drafts in the person's voice (`radar write --kind intercom`); Intercom replies sent after the person's yes (`src/services/outbox.ts`) | A node that drafts on the conversation and waits for the OK |
| The CX issue | Filing an issue for a ticket in its repo's team (`radar new --issue`) | Filing a **case**: a Radar epic whose issue goes in another team (CX), linked as the case, with the customer's conversation linked as context |
| The ENG issues under it | Plan passes file tickets with stories (`src/tasks/planpass.ts`); a ticket's `parent_of` relation mirrors to a Linear sub-issue when both have issues | Plan items filed under a given parent, each with its ENG issue made a sub-issue of the CX issue at filing |
| Development | The development workflow runs every development ticket to a PR and its merge | |
| Closing | Issues moved as their PRs open and merge; a parent closed once its children are | The case settled when its children are, then the reply drafted (`records/settled` in linked-work.md) |
| The story | Sections set by agents, notes from Radar's own steps, synced to Linear | A writer that keeps it reading as one current story (step 1) |
| Where issues go | A project, milestone and labels per repo or stream, fixed | Placement decided per ticket and kept right as the work moves (step 2) |

## Step 1: the story writer

Agents set a story's sections as they learn things, each in their own words, one section at a time. Read together, they drift: a summary written at filing says one plan, an approach rewritten after a step-back says another, and the outcome is in a note. A writer reads the whole record and rewrites the story so it reads as one account of the work as it stands now.

- **A one-shot stage**, `story`, with the `storyteller` role by default (a module: `src/stories/`). Like triage, it's one run with an answer of a set shape, on a cheap configuration. A workflow can name another role for it, and evals can trial one.
- **What it reads**: the ticket's title, type and status; the story as it stands and who set each section; the requirements and which are met; the brief; every note (review rounds and how they were settled, step-back decisions, evidence, the PR); the latest hand-back; the PR and its state; for an epic or a case, each child's title, status and outcome. Radar's ids are replaced by plain words before it reads anything, since nothing it writes may carry one.
- **What it writes**: every section, as the current picture. It may rewrite a section's words, merge what a note settled into it, and take out what's no longer true. It may not invent: everything it writes comes from what it read. A section it leaves out is kept as it is; it takes one out only by saying so. It never changes the requirements, which are the plan's (ticking one is evidence's job, through `radar story met`).
- **When it runs.** A ticket's story is **due** when something that changes the picture happened since the writer last wrote it: a section set by someone else, a note, a requirement met, a hand-back. It's written at the next **moment**: the ticket filed, a step-back decided, its PR opened, its PR merged or its work landed, the ticket done or cancelled. Otherwise it waits for 30 minutes of quiet, so a run setting four sections makes one rewrite, not four.
- **Which tickets.** Those with a story, and development work with a repo and a brief (which gets its first story from its brief and history). Research, step-back and round tickets have none of their own.
- **Where it runs.** A conductor job marks stories due from the event log and opens a `stories` tab when any is ready, which writes them one at a time (`radar story rewrite --due`). Never inside the conductor's loop.
- **In a workflow.** `radar story rewrite <ticket>` is a tool, so any workflow can write the story at a point of its choosing with a `core/command` node: the customer-request workflow writes the case's story once its research is in, before the CX issue is filed.
- **What it costs.** One cheap run per moment per ticket, roughly four to six per ticket over its life.
- **Removable.** Without the module, agents still set sections and the story still syncs; it just isn't rewritten as a whole.

## Step 2: placement, decided along the way

Placement is where an issue sits in the team's tracker: its **project**, its **milestone**, its **labels**, its **parent**, and the issues it **blocks** or is **related** to. Today a project, milestone and labels come only from fixed settings per repo or stream, which are empty for most of Radar's work; nothing creates a project or a milestone, and an epic never gets an issue, so its children reach Linear unrelated.

Each property is decided where the knowledge is, and changed when that knowledge changes:

| Property | Decided first | Changed when |
|---|---|---|
| Project | The ticket's parent's project, else its stream's project, else the project of the issue it was discovered from, else the filer names one | Its stream or parent changes |
| Milestone | A plan pass groups the items that roll out together into a named release; each item goes in that milestone | A step-back or re-plan moves it to another release |
| Labels | Its type (Bug, Feature, Improvement), its stream's labels (a theme), and what the filer adds | Its type changes (research finds a "bug" is a missing feature) |
| Parent | The epic or case it was filed under | It's moved under another |
| Blocks, related | Mirrored from Radar's relations (`blocks`, `discovered_from` as related); work in a block with an issue gets one, so the block shows | Blocks are mirrored as they're added and removed; related links only as they're added |

- **A stream is a project.** `radar tracker set --stream <name> --project "…"` maps it to one, by name. Only the person makes a project (`radar tracker project`), since the whole team sees it; Radar asks. Milestones it makes on its own, inside a project; parent issues and labels that exist it sets on its own.
- **A ticket's own place.** `radar issue place <ticket>` (and `radar new --issue-team|--issue-project|--issue-milestone`) sets a ticket's team, project, milestone or labels over everything it would inherit. A `release:<name>` label is a milestone; the plan pass's `release` field sets it.
- **An epic or a case is a parent issue.** It's filed once its first child has an issue, and the parent links follow.
- **Re-placing.** A change to any of the inputs above moves the issues Radar filed (a `place` action in the sync queue), children included. `ticket_links.placed` keeps what Radar last set: a project or milestone that differs from it was set by a person, and stays. Labels are only ever added, so a type that changes gains its new label and keeps the old one.
- **Nothing filed without a home.** A ticket whose project can't be worked out is filed into its team with no project, and the lead's briefing lists how many there are, never silently.
- **Backfill.** `radar tracker place --all --dry-run` over the open issues Radar filed, shown to the person; then without `--dry-run`. Epics whose children have issues are filed on the next pass.

## Step 3: cases across teams

- **Filing a case.** `radar new --type epic --issue-team CX [--issue-project "…"]` files a Radar epic outside any repo whose issue goes in the CX team, linked as a `case` (linked-work.md, "Kinds"). The conversation's link is in its story; linking it as a `context` record waits for a conversation record source.
- **Children under it.** Its work is filed with `--parent <case>` (or a workflow's agent node with `parent`); each one's issue goes in its repo's team (ENG) as a sub-issue of the CX issue, in the case's project and the item's milestone.
- **Settling.** When every child is done (or deployed, where the tracker tells), the case's issue closes, also when the tracker closes the children itself (`--moves tracker`): Radar looks at the parent ten minutes after each child's PR merges. The workflow goes on to the reply when its build map ends.

## Step 4: the customer-request workflow

A starter workflow (`src/flows/starters.ts`) the person saves and adjusts, built only from node types:

```
service.inbound (an Intercom conversation)
  → triage (core/agent: bug | feature | other | noise)
      bug     → root-cause analysis (core/agent, research)  ┐
      feature → options and research (core/agent, research) ┴→ file the case (CX issue, story from the research)
                → plan (core/agent: its parts, each {title, brief, repo, story})
                → each part runs the development loop as a ticket under the case (core/map of build agents)
                → draft the reply → core/ask for Radar: queue it in the outbox
      other   → research the answer and draft the reply → core/ask for Radar: queue it
      noise   → end
```

The case's team and project are the workflow's inputs (`case_team`, `case_project`), set as their defaults once it's saved, so the starter names nothing of anyone's. Only the lead or the person may send through a service, so the last step asks Radar to queue the reply; it then waits in the outbox for the person's OK, as every reply to a customer does. The person decides what else needs their OK: an approval before building is one `core/ask` node away, and new projects are always theirs. Everything else runs.

## Order

1. The story writer (step 1).
2. Placement (step 2), then the backfill.
3. Cases across teams (step 3).
4. The starter workflow (step 4), run first on a few real conversations with every step asking, then loosened.

## Open questions

- **Customer text and the writer.** A case's story quotes the customer. Should the writer for a case run only on configurations known not to train on what they're sent, as triage does?
- **Reopened cases.** A customer writes again on a case that's done: a new case, or the old one reopened?
- **Several customers, one problem.** Triage joins reports of the same problem into one case (inbound.md). Does each customer get their own reply drafted when it settles?
