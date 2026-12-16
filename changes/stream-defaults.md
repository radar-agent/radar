### Added

- A workstream can say where its new work starts: `radar stream new|set <name> --default-base <trunk>`. A task filed into it without `--base`, in a repo, starts from that branch, however it joins the stream: `--stream`, its epic, a title match, a plan pass, a worker's follow-up or a flow's step. A `--base` on the task still wins. The base is set once, when the task is filed (or put in the stream by hand before it starts), and `radar show` now lists it; how the task lands still follows its stream's `--land`. `radar stream` shows `new work from <trunk>`, and warns about a stream that matches a base or lands locally but has no default base.
- On-demand workstreams: `radar stream set <name> --on-demand` for a stream that only runs work arriving on its own, such as reviews people ask for. It's never reported as starved and never gets a plan pass, and its work still runs the moment it arrives. `--on-demand false` turns it off.

### Fixed

- Tasks filed into a workstream that builds on a local trunk no longer start from the repo's main branch when they weren't given a base: plan passes and workers' follow-ups stranded their work there, or matched no stream at all and opened pull requests on main.
- A worker's follow-up (`radar new … --discovered-from`) joins the workstream of the task it came from when it matches none of its own, as it already took that task's repo.
- A stream that fills only when work arrives no longer keeps telling Radar to plan its next batch or hold it; holding it would have stopped that work too. Radar's briefing and news now suggest making such a stream on demand.
