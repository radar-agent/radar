---
name: workflow-rules
description: Choosing which role runs each stage of the work (build, review, PR rounds…) per stream and repo, seeing what each stage costs, and turning repeated runs into script roles. Use when a stage should run on a different role for some work, or a stage's numbers look off.
roles: [lead]
---
# Which role runs each stage

- `radar workflow`: which role runs each stage, per stream and repo.
- `radar workflow which [--stream s] [--repo r] [--ticket id]`: the role each stage runs for that work, and why.
- `radar workflow numbers [--since 30d]`: each stage's runs, tokens and what a ticket cost after it.
- `radar workflow repeats [--stage s]`: a stage's runs that keep running the same commands and change nothing by hand. Each is a script role to write, with the command that makes it (load `roles` for script roles).

## Change one

`radar workflow set <name> --stage <stage>=<role> [when state=<a,b> checks=<re> labels=<a,b> title=<re>]… [--streams a] [--repos x] --why "…"`. Rules are tried in order and the first that matches runs. `radar workflow states <stage>` lists the states a rule may test, such as a PR's conflict, behind, failing or threads. `radar workflow history` and `radar workflow restore` undo a change. A locked workflow is the person's.

The same workflow chooses who runs its streams' and repos' development loop for new tickets: `--loop graph` (a run of the development workflow, the default), `code`, or `shadow` (the code, with the workflow answering beside it); `--development <flow>` names a copy of `development` to run instead; `default` unsets either.
