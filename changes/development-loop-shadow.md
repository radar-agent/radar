### Added

- Radar's development loop ships as a workflow named `development`, with the loop's limits as its nodes' settings: failed checks before moving up a model, blocked reviews before a step-back, a pull request's rounds before it steps back, and rebase rounds when landing. Radar's code still runs the loop; the workflow decides beside it in shadow, and `radar flow shadow` shows each decision with what the workflow would have chosen. Change a limit there to see what it would have done on real work before anything acts on it.
