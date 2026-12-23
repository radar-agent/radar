### Fixed

- A ticket whose reviewer timed out no longer loses its claim mid-review and goes back to a worker with nothing to fix: the claim is extended as each reviewer starts, a replacement for one that failed included.
- A ticket's development workflow run no longer sticks at its review when the process reviewing it died (the machine slept, a reviewer never came back): the next hand-back goes round the loop again from there and is checked and reviewed, instead of being refused with "Its development workflow couldn't take the hand-back".
- The tuner may start the trials it proposes while working its own ticket (its commands come from that ticket's worker), instead of being refused every time.
- A workflow run's request for a worker names its node's title filled in (`Build: Cart: total an empty cart as zero`), not the raw `{run.title}`.
