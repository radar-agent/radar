### Added

- Workflows have four new node types. `core/compute` works out values from what came before, each of a type you name, and `core/text` writes text from a template. `core/race` starts branches together, ends on the first to reach an exit and names it as `winner`. `core/map` runs its graph once for each item of a list, a few at a time (`concurrency`), and allows some items to fail (`failures`).
- A node can start on the nth of its `after`s to arrive: `"join": {"n": 2}`.
- Lists are typed by their items (`list<number>`), and a computed value is checked against its type as it runs.
- Expressions have `if`, `join`, `split`, `first`, `last`, `sum`, `min`, `max` and `round`.
