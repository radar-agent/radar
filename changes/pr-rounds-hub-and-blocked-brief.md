### Fixed

- **A pull request's rounds and reviews stay on the hub.** On a worker machine, `radar pr` isn't available, so a round placed there couldn't label its PR or push a rebase, and only got through when it ran again on the hub. Work a pull request points at is no longer placed on worker machines.
- **A round that goes back to the queue keeps the lead's brief.** A round that handed back to the queue (`radar done --status todo`, for example blocked until a rebase runs) marked the lead's round brief as used, so the round after it ran without the brief. The brief now waits until a round hands its work on to review or done.
