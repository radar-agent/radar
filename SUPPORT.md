# Getting help

| You want to | Go to |
|---|---|
| Set Radar up, or learn how something works | [radar-agent.dev](https://radar-agent.dev/docs): the quickstart for your harness, guides, recipes, and the command and config reference. [Troubleshooting](https://radar-agent.dev/docs/operating/troubleshooting) covers the common problems. |
| Report a bug | A [bug report](https://github.com/radar-agent/radar/issues/new/choose). `radar doctor` and `radar logs` show what to include. |
| Suggest a feature | A [feature request](https://github.com/radar-agent/radar/issues/new/choose). Check the [roadmap](docs/ROADMAP.md) first: it may already be planned. |
| Report a security problem | Privately, never in an issue: see [SECURITY.md](SECURITY.md). |
| Contribute | [CONTRIBUTING.md](CONTRIBUTING.md). |

## What to expect

Radar is maintained by a small team, in the open, on a best-effort basis. We read every issue and pull request, and aim to reply within a week; security reports within 3 working days.

## Versions

Radar follows [Semantic Versioning](https://semver.org/). Until 1.0, a minor version (0.x.0) may change commands, settings or record fields; each such change is listed in the [changelog](CHANGELOG.md) with what to do. Fixes go into the latest release only, so please check you're on it (`npm install -g radar-agent`) before reporting a bug. Pre-releases are on npm as `radar-agent@next`.
