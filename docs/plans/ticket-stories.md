# Plan: each ticket tells its own story

Status (2026-12-22): steps 1 and 2 built (see "Steps"); step 3 proposed. Builds on the trackers module (`docs/plans/trackers.md`, `src/trackers/`) and the development workflow (`docs/plans/workflow-language.md`).

## The problem

A ticket is written once, when it's filed, and never again. Today:

- **The brief and acceptance list are set at filing.** After that only the handoff changes, and each hand-back overwrites the last. No acceptance item is ever ticked (`acceptance[].done` is never set).
- **What the work learns goes nowhere a reader looks.** Research findings stay in the researcher's handoff. A planner's spec is read live by the worker and never written into the ticket. Review findings are in the `findings` table, step-backs in the event log, and the root cause of a bug in a worker's head. No prompt asks anyone to improve the ticket.
- **The Linear issue is a paragraph.** The trackers skill asks for "two or three sentences". The tracker contract has no way to change an issue's description, and Radar never comments unless an agent happens to run `radar issue comment`. One issue went through four blocking review findings, a stuck review and a rebase, and closed as Done with the same description it was filed with and no comments.

So nobody outside the process can tell what a change was, why it was made, what it touches, what was found along the way, or what risk it carries. And nobody can audit the work.

## What we want

Every ticket, and the issue it has in the team's tracker, tells the story of the change: why it exists, how it connects to the rest of the software, its scope and requirements, what was decided and why, the root cause when it's a bug, the risk, and the outcome. Every step of the work adds to it: filing, research, planning, the work itself, review rounds, step-backs, the PR and the merge.

Two kinds of writing, kept apart:

- **The description is the current picture.** It's rewritten in place whenever the picture changes: a decision, a changed scope, a root cause, a risk, an adjusted requirement. It never holds outdated sentences or history, and nothing in it contradicts what's being done. A reader who reads only the description knows what the change is now.
- **Comments are evidence.** Findings that back the plan, test results, review rounds and how each finding was settled, a step-back that kept the plan. They accumulate and never change the story.

The test for which is which: does it change what someone reading the description would believe? Then it's the description. Otherwise it's a comment.

## The design

### The story: a ticket's description, in sections

A ticket gets a description made of fixed sections, stored as one row per section in a core table, `ticket_story` (ticket, section, body, by, at). The sections are:

| Section | Holds |
|---|---|
| `summary` | What the change is, in a paragraph a person on the team reads first. |
| `why` | The problem, who it affects, the impact of leaving it. |
| `context` | How it connects to the rest of the software: the systems, the related work, what depends on it. |
| `scope` | What's in, and what's deliberately out. |
| `approach` | How it's being done, and the decisions taken (with why). Changes when a decision does. |
| `cause` | For a bug: the root cause, once known. |
| `risk` | What could break, who'd notice, how it's guarded. |
| `outcome` | What changed, how it was verified. Written as the work finishes. |

The requirements are the ticket's acceptance list, which already exists: each item is ticked when it's shown to be met (`radar story <id> met`), with the evidence as a comment.

A section is always replaced, never appended to. That keeps the description current: an agent that changes the approach rewrites `approach` as it now stands, and the old version lives only in the event log (`story_changed`) and the tracker's own description history.

The story is core, beside the brief and acceptance, because it's part of the ticket: internal tickets show it whether or not a tracker module is loaded. The brief stays what it is, the worker's directions (where to look, what we believe, what not to touch). The planning skill stops repeating the why and scope in the brief, since the worker now reads the story too.

### Comments: the ticket's notes

A note is an event, `story_noted` (ticket, by, text, kind), with no table of its own: the event log is already the append-only record, per ticket. `radar show` and the web ticket page list a ticket's notes under its description.

### Writing to it

**Agents**, through one command:

```
radar story <ticket>                                    the description and notes
radar story <ticket> set <section> "<text>"             replace one section
radar story <ticket> write "<markdown>"                 replace each section the markdown names (## Why, ## Scope, …)
radar story <ticket> note "<text>"                      add a note (evidence, a finding that backs the plan)
radar story <ticket> met <n> [--evidence "<text>"]      tick acceptance item n; the evidence becomes a note
radar new … --story "<markdown>"                        file a ticket with its story
```

Text that names a Radar id is refused (`src/forge/outbound.ts`): it means nothing to a reader outside Radar, and the story goes out.

**Radar's own code**, for what it already knows, as notes:

- Each review gate verdict: the round, each finding with its severity, and how it was settled (fixed, disputed and why, advisory). Read from the `findings` rows the gate writes.
- Each step-back's decision.
- The PR opening, a review on it asking for changes and the round that answered it, the merge or local landing.

**Who's told to write what**, in their prompts:

- The lead and stream-planner file each ticket with its story (`--story`), not just a brief: why, context, scope and risk at least.
- A researcher sets what it found that changes the picture (`context`, `cause`, `risk`), and notes the evidence.
- A planner writes `approach` for the ticket it plans.
- A worker notes findings as it goes, rewrites a section when it learns something that changes it (a root cause, a risk, a scope it had to change), ticks acceptance with evidence, and writes `outcome` before `radar done`.
- A step-back rewrites whatever its decision changes (`approach`, `scope`, acceptance through `radar patch ticket`).

Every worker's prompt shows the story as it stands, above the brief, so a decision made after filing reaches the next worker.

### Out to the tracker

The trackers module follows the new events the way it follows PRs, through its cursor and the `issue_moves` queue:

- `story_changed`, `acceptance_met`, and a change to the brief or acceptance queue a **describe** for each issue the ticket finishes. A describe waiting for an issue isn't queued twice, and it renders the ticket as it is when it runs, so a burst of edits is one update.
- `story_noted` queues a **comment** with the note's text.

The tracker contract gains `update?(c, key, { description })`. Linear implements it with `issueUpdate`. `issueBody` renders the description from the story: the summary, each non-empty section under its heading, the acceptance list with its ticks, and the brief collapsed under "Agent notes".

Radar rewrites only descriptions it owns:

- **Issues Radar filed** (`ticket_links.filed`): Radar rewrites the whole description. After each write it keeps what the tracker read back, and before the next write it reads the issue again. If a person has edited it since, Radar doesn't overwrite. The lead hears of it, and `radar issue describe <ticket> --force` writes it anyway.
- **Issues a person filed and linked**: Radar only comments. It never rewrites a person's description.

### Seeing it inside Radar

`radar show <ticket>` and the ticket page on the web show the description first (rendered as the issue would be), then the notes with who wrote each and when, then the run history as today.

## Steps

1. **The story and the tracker** (built):
   - The `ticket_story` table, `radar story` (show, set, write, note, met), `radar new --story`, and the events.
   - The story in every worker's prompt, `radar show`, and the web ticket page.
   - Notes from the gate, step-backs, the PR and the merge.
   - Describe and comment in the trackers module, with `update` on the contract and Linear.
   - The prompt changes: the trackers skill (no "two or three sentences"; file with `--story`), the planning skill (the story beside the brief), and the coder, researcher, planner, step-back and stream-planner roles.
   - Docs (`docs/site/`) and a `changes/` file.
2. **A writer** (built, as `src/stories/`; designed in `docs/plans/customer-requests.md`, step 1): the `story` stage (the `storyteller` role) rewrites the whole story from the ticket's record at its moments (filed, a step-back decided, its PR opened or closed, its work landed, done or cancelled), or after 30 minutes with no change. `radar story rewrite <ticket>` is a tool, so a workflow places a rewrite at a step of its own with `core/command` rather than a node type of its own.
3. **Backfill** (optional): `radar issue describe` over the open issues Radar filed, each from the ticket's brief, handoffs and findings, once a writer exists to turn those into a story.

## What to check while building

- How Linear normalizes markdown on save (headings, task lists, `<details>`), so the read-back comparison doesn't take Radar's own write for a person's edit.
- Linear's rate limits against a busy hour of notes. If they bite, notes for one issue are batched into one comment per pass.
- That nothing in the story path writes Radar ids outward: the refusal at `radar story` plus the existing check in `outbound`.
