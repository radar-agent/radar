### Added

- `radar find "<what you want to do>"` lists the commands, skills, settings, workflow node types and starter workflows for a job, best first, in the words people use: "stop a running worker" finds `radar status <id> todo`. Every agent that can run commands is told about it, so none has to carry every list in its prompt.
- A worker starting on a ticket is pointed at up to two skills its role doesn't have, when the ticket's title matches what a skill says it's for, each with how to load it.
- `radar skill stats` lists what agents looked for with `radar find` and found nothing for: each is a skill to write, or a help line to make plainer.
- Skills for the parts you can take out (`flows`, `workflow-rules`, `plugins`, `services`, `trackers`, `fit`, `improving`), shipped with each part and gone when it's removed. A skill's front matter can name the roles it's for (`roles: [lead]`), and those roles get it without listing it.

### Changed

- Radar's operating guide is a short map: one line per part of the job, with its main commands and the skill that has the rest. The detail moved into skills Radar loads before doing that part, so its starting prompt is about 3,000 tokens shorter and leaves more room for memory and the task.
- `radar help status` has a line for stopping a running worker, and `radar new`'s help says it files a ticket.

### Fixed

- A packaged install has each part's own roles and skills (the tuner role among them): the build now copies them beside the code.
