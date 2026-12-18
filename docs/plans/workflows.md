# Plan: workflows Radar designs and tunes

Radar's work moves through stages, and a workflow chooses the role for each stage per stream and repo (`docs/ARCHITECTURE.md`, "Stages and workflows"). The goal is that the lead, with the person's limits around it, designs the flow for each kind of work: narrow roles where a general one wastes tokens, a script where no model is needed, a stage inserted where work keeps failing the same way, each measured node by node and as a whole, and each change tried on real work before it's kept.

## Built

1. **Stage apart from role.** A ticket stores its stage; code asks the stage. Which role runs it is chosen when the run starts (`chooseRole`), from the ticket's own role, the workflows, the role that built the PR, or the stage's own; each choice must fit the stage.
2. **Workflows as data** (the `workflows` module): ordered rules per stage with conditions (a failing check's name, a label, the title), scoped to streams and repos, versioned, lockable by the person; `radar workflow …` and the read-only Flow page.
3. **Measurement per stage and per workflow.** Runs keep `role`, `stage` and `workflow`; ledger rows carry `stage` and `workflow`; `radar workflow numbers` adds what a ticket cost after the stage that made it.
4. **Experiments on a stage** (the `evals` module): a challenger role on some of a stage's worker runs, a win applied as an improvement of kind `stage`.
5. **Script roles** (`script: true`): a role whose body is commands, run in the ticket's checkout instead of an agent, each checked by the policy as an agent's shell command is, with no model. A workflow rule sends matching work to it (`pr-round=regen-client when checks=^Codegen`); one that fails costs no attempt, and a script that ran on a ticket isn't chosen again until a model runs or the work moves (a push, a new head), so the next run is the next rule's role.
6. **Finding script jobs** (`radar workflow repeats`): a stage's runs that ran the same shell commands in the same order and changed no file by hand, with what they spent and the script role that would do them. The lead writes the role from it, puts it first in a rule and reads `radar workflow numbers` to see it hold up.
7. **The rule editor**: the Flow page edits a stage's rules in a workflow (roles, conditions, order, why), saved as a version, with what each role has cost on that stage.
8. **Work types and states.** Each stage's work has types (`ticket`, `pr`, more from modules through `WORK_TYPES`) with states Radar reads from the database; a rule can test them (`pr-round=rebaser when state=behind`), and `radar workflow states` lists them.
9. **Flows** (the `flows` module): steps that each file a ticket or run another flow, nested to any depth, leaving by the state their work ends in or a result its worker reports; versioned, moved on by the conductor, drawn on the Flow page (`docs/site/automation/flows.mdx`).
10. **Composing flows** (the step format, since replaced by the workflow language: `docs/plans/workflow-language.md`; flows in it convert to workflows on update). Parallel branches joined by `all:`, `any:` and `<branch>:` states; ask steps (an inbox question whose option is the exit, withdrawn when the step moves on, 3 days unless timed otherwise); typed outputs read from a JSON block in the handoff and passed on as strict templates, and inputs a run or a parent step gives; triggers on a schedule (no catch-up, skipped while running) or an event (a cursor, never from a flow's own tickets, a daily cap); timeouts, bounded retries, `maxVisits` with a `limit` exit and `otherwise`; one step budget per run tree, versions pinned at the top run's start, depth at most 10, branch work cancelled when a step leaves; `resume` for a stuck run; warnings for endings with no exit; flows the person locks; editing, starting, stopping and resuming on the Flow page. What other systems taught (n8n, Node-RED, Step Functions, Temporal, Zapier, GitHub Actions, IFTTT): an unrouted ending must never pass silently, every wait needs a timeout, retries and loops need bounds, a parent's cancel must reach its children, a nested run must not change under itself, and a missing value must not become an empty string.

## Next

The workflow language (`docs/plans/workflow-language.md`) replaces items 11, 13 and 14 below with one design: typed node graphs, node types from plugins, outside events, and the development loop as a workflow. Item 12 carries on inside it.

11. **Typed handoffs and inserted stages.** Each stage declares what it hands the next (a diff, findings, a plan, a page), checked like a reply with a shape (`src/harness/reply.ts`). A workflow may insert a stage of its own between two (a lint fixer before the gate, a test writer after build), with edges the Flow page draws; the core's stages keep their meaning.
12. **Narrow agent roles, and replays.** Beyond scripts: the lead drafts a narrow agent role from the runs of a stage that keep doing the same kind of thing (their files and findings, not only their commands), tries it with `radar improve try --stage`, and keeps it only if it wins. Replays run a role against recorded past work offline (the checkout at the run's start, its brief, the outcome known), so a candidate is screened before it touches live work.
13. **Inserting stages on the Flow page**, once workflows can insert them (11): drawn as new boxes between two, each saved as a version with its why.

14. **More of flows.** Events from outside Radar (a webhook, a service's message) as triggers once a service records them; a step that hands a typed value into the review gate or a PR round (needs 11); a visual editor that draws and saves a flow, as the rule editor does for workflows; a flow's numbers (runs, ends reached, cost per run) beside the stages'.

## Limits that stay

- A workflow never widens what a role may do: the role's own tools, read-only and commits decide, and a role that doesn't fit its stage is passed over.
- Locking a workflow, and every limit on Radar changing itself (level, pins, budget), is the person's.
- A ticket the person or the lead gave a role keeps it.
