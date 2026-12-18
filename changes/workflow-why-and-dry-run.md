### Added

- `radar flow why <run>` says what a run did and where to look first: a failed contract, then an error or timeout, then where it stuck, then the node that took most of its cost, time or rework. It reads the run's records and asks no model.
- `radar flow dry-run <name>` runs a version with nothing filed, asked, run or sent, so you see the path a change would take. `--replay <run>` uses what each node ended by in a real run, and `--assume node=outcome` takes the path you choose.
- `radar flow numbers` lists how often each edge was taken, with a loop's extra rounds as rework.
- A version Radar made that breaks a guardrail its parent kept, over 5 finished runs, is put back to the parent, and Radar tells you. A version you made stays live, and Radar tells you what broke.
