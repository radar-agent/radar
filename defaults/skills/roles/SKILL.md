---
name: roles
description: Choosing the role for a ticket, and designing or changing a role (a kind of agent) to fit what the person needs: its purpose, prompt, skills, tier and models. Use when no role's description fits the work, the person asks for a new kind of agent or a change to one, or a role's record shows it struggling.
---
# Roles

A role is a kind of agent: what it's for, its prompt, tools, skills, tier and models. Your briefing lists the roles you give tickets, with what each is for. `radar role list --all` and `radar role show <role>` show the rest.

## Choose one

Read each role's description (your briefing, `radar role list`), and give each ticket the role whose description fits the work. With none it gets coder when it has a repo and researcher when it doesn't. When a ticket fits no role well, a new role may be worth it: suggest it to the person in one line ("a triage role for bug reports, read-only, on a small model?") and make it once they agree.

## Design one

Make it narrow: one kind of job, done the same way each time.

- **Description** (`--description`): what work is matched against, so make it the whole answer to "should this ticket go here?" in a sentence or two: the kind of work it's for, what it's best at, and its limits. "Answers a question with sources: how something works, what the options are, what a codebase or the web says. Read-only: for questions, not changes." Not a list of skills or tools.
- **Prompt** (`--prompt`): the job, written for that job. What it's given, what it produces and in what form, how it knows it's done, what it must not do. Say what good looks like with one concrete example. Leave out what every agent already gets (the stance, the rules, the handoff format).
- **Skills** (`--skills a,b`): the how-tos it needs. `radar skill list` shows them all. A skill only it needs is better than a long prompt.
- **Tier** (`--tier frontier|small`): small for bounded work with a clear answer (lookups, searches, docs, small planned fixes); frontier for judgement, design, and changes across many files.
- **Start from a role that's close**: `radar role new <name> --from <role> --description "…"`, then change what differs with `radar role set <name> …`.
- **Tools and read-only are the person's.** A new role gets read-only research tools unless it copies another's. If it needs to write code or run commands, tell the person what to set and why.
- **Models**: give it its own list, best first, across two or three connections: `radar models route <role> <configuration>...` (load `models`).

## Change one

Change a role's prompt, skills or models when the person asks, or when its record shows it struggling: `radar usage --by role`, review results in `radar models brief`, and repeated re-briefs of its tickets. Change one thing at a time and say what you changed and why. `radar role history <role>` and `radar role restore` undo a change.
