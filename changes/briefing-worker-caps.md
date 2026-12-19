### Fixed

- Radar's briefing names how many workers can run on each machine ("up to 6 workers at once (5 on this machine, 1 on box)"), and which machines get no work and why. It named only `maxWorkers`, which holds this machine alone: a worker machine's own cap is on top of it. The conductor also counts this machine's room from its own cap when that's lower than `maxWorkers`, and counts none for it when it's switched off.
