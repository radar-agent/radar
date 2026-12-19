### Fixed

- After you merge, a build of the merge commit that failed before any of your code ran (GitHub couldn't start the job, or the job failed checking the code out or setting up) is run again once, instead of going to Radar as a broken base. A second failure of that kind goes to Radar like any other red build, saying it was run again.
