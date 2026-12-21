### Fixed

- Work that couldn't be reviewed because no reviewer could run (every configuration of the code reviewer at its usage limit, held or switched off) no longer sits in review unnoticed. Its handoff says it's waiting for a reviewer, and once one can run Radar sends it back to its worker to hand the unchanged change back, so it goes through review by itself (`review_waiting`, then `review_retry` in the event log).
