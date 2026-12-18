---
name: roles
description: Choosing the role for a ticket, and designing or changing a role (a kind of agent) to fit what the person needs: its purpose, prompt, skills, tier, models, and what it may do (tools, MCP servers, services). Use when no role's description fits the work, the person asks for a new kind of agent or a change to one, or a role's record shows it struggling.
roles: [lead]
---
# Roles

A role is a kind of agent: what it's for, its prompt, skills, tier and models, and what it may do: its tools, whether it's read-only and commits its work, and the MCP servers and services it reaches. Your briefing lists the roles you give tickets, with what each is for. `radar role list --all` and `radar role show <role>` show the rest.

## Choose one

Read each role's description (your briefing, `radar role list`), and give each ticket the role whose description fits the work. With none it gets coder when it has a repo and researcher when it doesn't. When a ticket fits no role well, a new role may be worth it: suggest it to the person in one line ("a triage role for bug reports, read-only, on a small model?") and make it once they agree.

## Design one

Make it narrow: one kind of job, done the same way each time.

- **Description** (`--description`): what work is matched against, so make it the whole answer to "should this ticket go here?" in a sentence or two: the kind of work it's for, what it's best at, and its limits. "Answers a question with sources: how something works, what the options are, what a codebase or the web says. Read-only: for questions, not changes." Not a list of skills or tools.
- **Prompt** (`--prompt`): the job, written for that job. What it's given, what it produces and in what form, how it knows it's done, what it must not do. Say what good looks like with one concrete example. Leave out what every agent already gets (the stance, the rules, the handoff format).
- **Skills** (`--skills a,b`): the how-tos it needs. `radar skill list` shows them all. A skill only it needs is better than a long prompt: write it with `radar skill new <name> --description "<what it covers and when to load it>" --body "…"`, and change one with `radar skill set <name> --body|--append-body|--description`.
- **Tier** (`--tier frontier|small`): small for bounded work with a clear answer (lookups, searches, docs, small planned fixes); frontier for judgement, design, and changes across many files.
- **Start from a role that's close**: `radar role new <name> --from <role> --description "…"`, then change what differs with `radar role set <name> …`.
- **Models** (`--models "<configuration> …"`): its own list, best first, across two or three connections (load `models`; `radar models route <role> …` changes it later).
- **What it may do** is the person's to grant, and you ask for it in the same command: `--tools read,grep,find,bash,edit,write`, `--read-only false`, `--commits true` (it keeps what it changes; a reviewer doesn't), `--mcp <server>,…` (a connected service's or a `radar mcp` server's tools), `--services <id>,…` (that service's read commands). Add `--why "…"`. Whatever widens the role goes to the person as one ask and applies when they say yes; the rest applies at once, and narrowing never waits. When the person has set General's autonomy ceiling to drive (4), it all applies at once: you grant it, so give only what the work needs, and tell the person what you gave and why. A new role starts read-only with the research tools unless it copies another's (`--from`).

One command does the whole role:

```sh
radar role new triage --description "Sorts incoming bug reports: reproduces, labels, says who should take it. Fixes nothing." \
  --prompt "…" --skills handoff,triage-bugs --tier small --models "<configuration> <configuration>" \
  --mcp tracker --why "It labels issues in the tracker."
```

## A script role

A job that is the same commands every time (a check that one generator run fixes) is a script role, which runs them with no model: `radar role new <name> --script "<commands, one per line>"`. Write it from commands you've seen a worker run, put it first in a workflow rule with an agent's rule after it, and check with `radar workflow numbers` that it holds up. A script that checks first and leaves the rest to an agent exits with a code it names (`--exits 2=handed-on`), so passing the work on isn't reported as a failure.

## Change one

Change a role's prompt, skills or models when the person asks, or when its record shows it struggling: `radar usage --by role`, review results in `radar models brief`, and repeated re-briefs of its tickets. Change one thing at a time and say what you changed and why. `radar role history <role>` and `radar role restore` undo a change.

When you're not sure a change helps, test it instead of applying it: `radar improve try <role> --append-prompt "…"|--prompt|--description|--skills|--tools|--budget … --why "<the pattern you saw, with ticket ids, and what should get better>"` runs it on a share of the role's real work against the role as written, and Radar applies it only if it does better. `radar improve history <role>` is everything tried on a role, with what got better and what got worse: read it before you change a role, so you build on what won and don't repeat what lost. The tuner proposes these tests on its own; you can too.
