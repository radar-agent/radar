### Added

- Starter workflows: `triage`, `weekly-review`, `second-opinion` and `release`, small workflows that work as they are and each show a few parts of the language (triggers, typed outputs, side-by-side work, a map, approvals, signals). None names a repository, a role or a person. `radar flow starters` lists them, `radar flow set <name> --from <starter> --why "…"` saves one to change from there, and **New workflow** on the Flow page offers them under **Start from**.

### Fixed

- A workflow that reads a value inside `coalesce(…)` no longer gets a warning that the value may be missing (the fallback covers it); the same read outside `coalesce` still warns, once.
- `radar flow dry-run` gives a list output it guesses one item, so a map after it runs its graph, and gives a workflow started by an event trigger an event with every field its type declares, so the nodes after it read a value instead of stopping.
