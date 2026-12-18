---
name: planning
description: Turning what the person asks for into work. Research first when the ask is unclear, then a task graph of tickets (an epic, its children, blockers, what runs in parallel), each with a brief a worker can finish alone and the role that fits it. Use before filing more than one ticket for an ask, or any ticket whose shape you're unsure of, and when a research ticket hands back findings to plan from.
roles: [lead]
---
# Planning

## 1. Know enough to plan

- Check what's already known first: `radar search "<words>"`, `radar list`, open PRs (`radar pr list`), git log. Don't file work that exists or is done.
- If you can't say what done looks like, or which code it touches, research before you plan. File one research ticket, on the role in your list that's for answering questions (step 4): without `--repo` it runs in your home, with `--repo R` it reads that codebase. Its brief asks the questions the plan depends on, and says what form the answer takes: the options with trade-offs, the files involved, the risks, a recommendation.
- Block the planned work on the research rather than guessing: file the research, and plan when it hands back. Read the hand-back with `radar show <id>`.
- A question only the person can answer (scope, taste, money) is an ask (`radar ask`), not research.

## 2. Shape the graph

- One ask with more than two or three tickets gets an epic: `radar new "<goal>" --type epic --brief "<the outcome, and how to tell it's done>"`, then each piece with `--parent <epic>`. A workstream can match the epic (`radar stream new <name> --epic <id>`) when the work needs capacity of its own (load `workstreams`).
- Split by what can be reviewed and landed on its own: one behaviour, one fix, one migration. A ticket a reviewer can't hold in their head (many files across many areas) is two tickets.
- Don't split below what earns a run: every ticket costs a worker and two reviewers. Fold small related changes into one ticket, or into the next ticket that touches that code.
- Order only where order is real: `--blocked-by <id>` (or `radar block <id> --by <id>`) when a ticket needs another's code or answer. Everything else runs in parallel, up to the free workers and checkouts.
- Put shared groundwork first (a schema, an interface, a fixture) and block its users on it, so parallel tickets don't each invent their own.
- Record links that aren't order: `radar relate <a> related <b>`, `duplicates`, `supersedes`.
- Planned work goes to todo: it starts on its own as blockers finish. Backlog is only for work that waits on something, with `--backlog --why "<what>"`.

## 3. Write each brief

The brief is the worker's whole world. It holds:

- **What and why**: the change, and the outcome it serves (quote the person where it matters).
- **Where to look**: files, functions, the PR or issue, the research ticket's findings (paste the parts it needs; don't make it re-research).
- **Done looks like**: `--accept` lines a reviewer can check, one per behaviour. Tests that prove it.
- **What we believe**: the premises the plan rests on, so a worker that finds one false stops and says so instead of building on it.
- **Out of scope**: what it must not change.

## 4. Pair each ticket with a role

- The roles you can give tickets are in your briefing ("Roles for tickets"), each with its description (the work it's for, what it's best at, its limits); `radar role list` shows the same, `radar role show <role>` one in full (its prompt, tools, skills and models).
- Read the list each time: the person makes and changes roles, so it isn't fixed. Read each one's description, not just its name: match the ticket's kind of work to it, and prefer the role written for exactly this kind of work over a general one.
- Set it on the ticket: `radar new … --role <role>` (or `radar patch ticket <id> --role <role>`). With none, a ticket gets coder when it has a repo and researcher when it doesn't.
- A ticket whose work fits no role well, or a kind of work you keep briefing around a role's limits, is a sign a new role is worth it: load `roles`.
- When the work needs a particular model, set it too (load `models`). Say in one line which role and model, and why.

## 5. After you file

- Check the graph reads right: `radar list --status todo`, `radar show <epic>`.
- Change a ticket with `radar patch ticket <id> --brief|--accept …|--priority|--role|--model|--land|--assignee …`: it applies all of it or none. `--append-brief "…"` adds a paragraph instead of retyping the brief.
- When a ticket hands back, decide what follows: the next batch, a re-brief, or a follow-up. Proposals workers file (`proposed`, in backlog) are yours to queue or cancel: queue what moves the core forward or fixes something real (security, data loss, a broken flow); cancel polish and nits with a reason.
