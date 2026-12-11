# Plan: workflows Radar designs and tunes

Radar's work moves through stages, and a workflow chooses the role for each stage per stream and repo (`docs/ARCHITECTURE.md`, "Stages and workflows"). The goal is that the lead, with the person's limits around it, designs the flow for each kind of work: narrow roles where a general one wastes tokens, a script where no model is needed, a stage inserted where work keeps failing the same way, each measured node by node and as a whole, and each change tried on real work before it's kept.

## Built

1. **Stage apart from role.** A ticket stores its stage; code asks the stage. Which role runs it is chosen when the run starts (`chooseRole`), from the ticket's own role, the workflows, the role that built the PR, or the stage's own; each choice must fit the stage.
2. **Workflows as data** (the `workflows` module): ordered rules per stage with conditions (a failing check's name, a label, the title), scoped to streams and repos, versioned, lockable by the person; `radar workflow …` and the read-only Flow page.
3. **Measurement per stage and per workflow.** Runs keep `role`, `stage` and `workflow`; ledger rows carry `stage` and `workflow`; `radar workflow numbers` adds what a ticket cost after the stage that made it.
4. **Experiments on a stage** (the `evals` module): a challenger role on some of a stage's worker runs, a win applied as an improvement of kind `stage`.

## Next (one pull request, on top of the above)

5. **Script roles** (`kind: script`). A role whose body is commands, not a prompt: run in the ticket's checkout under the same hook and policy as an agent's shell, with no model. A workflow rule sends a matching stage to it (`pr-round=regen-client when checks=^Codegen`). It succeeds when its commands exit 0 and, for a PR round, the finding it was chosen for is gone on the next read; otherwise the stage's next rule runs on the same work, so a script never leaves work worse than the agent would. Its runs cost no tokens and are measured like any role's. The lead writes one only from commands it has seen a worker run (the event log), and the person's limits on what a role may run apply unchanged.
6. **Typed handoffs and inserted stages.** Each stage declares what it hands the next (a diff, findings, a plan, a page), checked like a reply with a shape (`src/harness/reply.ts`). A workflow may insert a stage of its own between two (a lint fixer before the gate, a test writer after build), with edges the Flow page draws; the core's stages keep their meaning.
7. **The lead creating narrow roles, and replays.** The lead drafts a narrow role from the runs of a stage that keep doing the same thing (their commands, files and findings), tries it with `radar improve try --stage`, and keeps it only if it wins. Replays run a role against recorded past work offline (the checkout at the run's start, its brief, the outcome known), so a candidate is screened before it touches live work.
8. **The visual editor.** The Flow page edits a workflow: drag a role onto a stage, add a rule, insert a stage, each saved as a version with its why, and each change shown with the numbers it should move.

## Limits that stay

- A workflow never widens what a role may do: the role's own tools, read-only and commits decide, and a role that doesn't fit its stage is passed over.
- Locking a workflow, and every limit on Radar changing itself (level, pins, budget), is the person's.
- A ticket the person or the lead gave a role keeps it.
