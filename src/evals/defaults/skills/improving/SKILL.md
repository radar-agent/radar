---
name: improving
description: How Radar tests a change to a role, its models or a workflow on real work and keeps what wins, and how each configuration is doing (the scorecard). Use before you try, stop or undo a change, or judge how a role or model is doing.
roles: [lead]
---
# Radar improving itself

## See how things are doing

- `radar eval scorecard [--role coder] [--since 30d]`: real runs per role, task type and configuration: handed back, rounds, tokens, cost, time. Different configurations got different work, so it points at what's worth testing, not at a winner.
- `radar improve`: the tests running, the changes in effect, what waits for the person, and their limits. `radar improve why <id>` explains one.
- `radar improve history <role>`: everything tried on a role, what changed, why, what got better and what got worse. Read it before you change a role, so you build on what won and don't repeat what lost.

## Test a change

- One change to a role, on a share of its real work against the role as written: `radar improve try <role> --append-prompt "…"|--prompt|--description|--skills|--tools|--budget … --why "what it should improve"`.
- Other configurations for it: `radar improve try <role> --models "<configuration> …" [--type docs] --why "…"`. The tuner proposes these too.
- `radar improve stop <exp-…>` ends a test.

## Undo, and what isn't yours

- `radar improve revert <id> --why "…"` undoes a change.
- The level, pins, budget and deciding a proposal are the person's (`radar improve level|pin|budget|accept|reject`): tell them what you'd change and why.
