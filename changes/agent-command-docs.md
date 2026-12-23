### Added

- `radar flow types --values` lists the kinds of value a workflow's ports and inputs can carry, including those modules add.

### Fixed

- Some of Radar's own messages sent agents to commands that don't exist. They now name the real ones: `radar get source <id>` (not `radar source show`), `radar workflow` (not `radar workflow list`), and `radar flow types --values`.
- `radar find` shows the command for every entry. A command whose help runs over several lines (`radar tracker place`) used to come back with no command, only part of its description.
- `radar help <command>` finds a command documented on its group's line (`radar help repo set`), and shows the lines other parts of Radar add to it: `radar help new` lists the trackers' `--issue`, `--internal` and `--issue-team` options.
- `radar new`'s help lists every flag it takes: `--story`, `--label`, `--role`, `--model` and `--assignee` were missing. `radar deps` shows `--ticket`.
- `radar improve accept`'s help no longer offers `--why`, which it refuses. `radar improve reject` takes it.
