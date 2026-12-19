# Radar documentation

| Start here | |
|---|---|
| [Getting started](GETTING-STARTED.md) | Install Radar, run the demo, add your first repo, teach it how you work, voices and styles, and fixes for common problems |

| Understand it | |
|---|---|
| [Architecture](ARCHITECTURE.md) | How Radar is built. A small core, plus modules you can each take out: every extension point, which modules fill it, how information moves between them, and how to write one. Then each part of the core: records, tickets, the checkout pool, the conductor, machines, the review gate, pull requests, landing work, talking to workers and logging |
| [Models](MODELS.md) | How Radar decides which harness, connection, model and effort each agent runs on: what you switch on, what each role runs on, how the lead chooses, and how to add a harness |
| [Vision](VISION.md) | What Radar is for, where it's going, and the research behind each design decision |

| Plans | |
|---|---|
| [Modules](plans/modules.md) | Making every piece removable: where the core still calls features directly, the extension points still to add, and the order of the refactors |
| [Plugins and skills](plans/plugins.md) | Claude Code's plugin format, plus what a plugin needs from Radar. Installing and running plugins on any harness |
| [Tools](plans/tools.md) | Replies with a shape, and Radar's commands as typed tools for agents |
| [Machines](plans/machines.md) | Worker machines on your network (`radar node`), the harness registry and git hosts. What's built and what's next |
| [Radar on your phone](plans/mobile.md) | Talking with Radar, your inbox and the work from a phone, and push notifications |
| [Radar improving itself](plans/evals.md) | The evals module. It measures each configuration on your own work, runs experiments on real tickets, applies what wins within your limits, and later tunes roles |
| [Services](plans/services.md) | Connecting Google, Linear and other services. The vault, and MCP servers and sign-ins that Radar holds for every harness |
| [Documentation site](plans/docs.md) | The public docs at radar-agent.dev: the sitemap, the harness selector, the reference generated from code, and the checks |

| Project | |
|---|---|
| [Roadmap](ROADMAP.md) | What we're building next |
| [Changelog](../CHANGELOG.md) | What changed |
| [Security](../SECURITY.md) | The threat model, privacy, and how to report a vulnerability |
| [Contributing](../CONTRIBUTING.md) | Setting up to develop, a map of the project, and how to add a feature as a module, or a role, skill, harness, table or record type |

**Reference from the CLI itself.** `radar help` lists every command. `radar schema` lists every record type, with its fields and who can set them.
