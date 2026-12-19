### Fixed

- Work handed to a worker machine that stops taking work before picking it up (offline, switched off, or on another Radar version) goes back to the queue at once, without costing the task a try. It used to sit until its lease ran out five minutes later and count as a failed attempt.
- A hub that starts on a new version stops giving work to a machine still on the old one straight away, instead of placing work there until that machine's next check-in.
- The hub keeps its settings when `config.json` doesn't load, so a bad or half-written file no longer fails every call from the runs on worker machines.
