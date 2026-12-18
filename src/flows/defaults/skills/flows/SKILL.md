---
name: flows
description: Workflows as graphs of typed nodes (an agent's task, a script, a question for the person, a switch, a wait, a loop, triggers on a schedule or an event): starting from a starter, changing one safely, trying a version beside the live one, and fixing a stuck run. Use before you build, change, start or debug a workflow.
roles: [lead]
---
# Workflows

A workflow is a graph of typed nodes: an agent's ticket, a script, a question for the person, a switch, a wait, a loop, a group, another workflow, and triggers on a schedule or an event. `radar flow guide` explains the language; `radar flow types` and `radar flow type <type>` the nodes; `radar flow events` what a trigger or wait can name.

## Start from something

`radar flow starters` lists workflows to begin from: save one with `radar flow set <name> --from <starter> --why "…"`.

## Read one

- `radar flow show <name>`: in run order, with each node's numbers. `radar flow numbers <name>`: with each edge taken.
- `radar flow runs`, `radar flow run <id>`; `radar flow why <run>`: where a run went wrong, most certain first.
- `radar flow dry-run <name> [--replay <run>] [--assume node=outcome]`: the path a version takes, nothing filed or sent.
- `radar flow shadow`: the development loop's decisions beside what the development workflow's params would choose.

## Change one

- By operations: `radar flow edit <name> --ops '<json>' --why "…" --hypothesis "…"`. A whole document: `radar flow set <name> --file <path> --why "…"`. Either is checked whole before it saves; `--removes a,b` drops nodes on purpose; `--draft` saves without making it live.
- `radar flow promote|rollback|restore` move between versions.
- `radar flow try <name> --version <n> --share 20 --why "…"` sends a share of new runs to a candidate beside the live one; `radar flow try <name>` compares them once each side has 5 finished runs. Promote the winner, or `--stop`.
- You change params and roles at autonomy 3 and the structure at 4 (General's ceiling, which the person sets, not its level). Below that, save it with `--draft` and ask the person to promote it. A locked workflow is the person's.

## Run one

- `radar flow start <name> --title "…" [--input k=v]…`: its work is filed as you.
- `radar flow resume <id> [--at node] [--latest] --why "…"` resumes a stuck one; `radar flow stop <id> --why "…"` stops one.
- A stuck run is news to you, and so is a version you made that broke a guardrail (Radar puts its parent back) or a candidate you tried that broke one (Radar stops the try).
