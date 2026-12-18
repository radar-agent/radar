### Fixed

- A workflow change Radar makes from its own session is recorded as Radar's (`agent:lead` in `radar flow history`), not as yours. It is still held to General's ceiling, and Radar can save a change it may not make live as a draft (`--draft`), for you to promote.
- `radar flow shadow` records Radar's checks each time a change fails them, whether or not the work can move to a stronger model, and records each decision once for each new set of facts, instead of again on every read of a pull request.
- `radar flow dry-run development` no longer stops at its first decision node: `--assume checks=passed` (or any of a decision node's outcomes) is used, and with none given the node takes its first outcome.
- `--input name=value` reads the value as the input's declared type (`true` and `false` for a bool, a number, JSON for a list or json), and refuses one that isn't. `radar flow check` warns when an expression compares a typed input with a value of another type (`input.urgent == 'true'` for a bool).
- On a pull request, a round run by a script role (a rebase, say) no longer counts toward the round budget that makes Radar step back.
- A save refused because the workflow changed meanwhile says which version is newest and to save with `--base <that version>`.

### Added

- `radar flow shadow --json` lists every decision (the task, the node, the facts, what the code chose and what the workflow would have chosen), and `radar flow numbers development` counts the shadow's decisions per node and per outcome.
- `core/script`'s documentation shows how a script names its outcome and outputs on its last line of output.
