### Added

- `radar flow try <name> --version <n> --share <percent> --why "…"` sends a share of a workflow's new runs to a candidate version beside the live one. `radar flow try <name>` compares the two over the try's runs (goal, guardrails, minutes, cost per run) once each has 5 finished runs. `--stop` ends the try, and promoting the candidate ends it as promoted. Radar stops a try it started when the candidate breaks a guardrail the live version keeps.
