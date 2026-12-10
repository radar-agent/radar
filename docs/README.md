# Radar documentation

| Start here | |
|---|---|
| [Getting started](GETTING-STARTED.md) | Install, the demo, your first repo, teaching it, voices and styles, troubleshooting |

| Understand it | |
|---|---|
| [Architecture](ARCHITECTURE.md) | How it's built: a small core plus modules that can each be taken out, every extension point and which modules fill it, how information moves, writing a module; then the core's parts (records, tickets, the checkout pool, the conductor, machines, the review gate, pull requests, landing work, talking to workers, logging) |
| [Models](MODELS.md) | Harness, connection, model and effort: what may be used, what each role runs on, how the lead chooses, how to add a harness |
| [Vision](VISION.md) | What Radar is for, where it's going, and the research behind each design decision |

| Plans | |
|---|---|
| [Modules](plans/modules.md) | Every piece removable: where the core still calls features inline, the extension points still to add, and the order of the refactors |
| [Plugins and skills](plans/plugins.md) | Claude Code's plugin format plus Radar's requirements; installing and running them on any harness |
| [Tools](plans/tools.md) | Replies with a shape, and Radar's commands as typed tools for agents |
| [Machines](plans/machines.md) | Worker machines on your network (`radar node`), the harness registry, forges; what's built and what's next |
| [Radar on your phone](plans/mobile.md) | Talking with the lead, the inbox and the work from a phone; pushes |
| [Radar improving itself](plans/evals.md) | The evals module: measuring each configuration on your own work, experiments on real tickets, applying what wins within your limits; tuning roles |
| [Services](plans/services.md) | Connecting Google, Linear and others; the vault; MCP servers and sign-ins held by Radar for every harness |
| [Documentation site](plans/docs.md) | The public docs at radar-agent.dev: sitemap, the harness selector, generated reference, checks |

| Project | |
|---|---|
| [Roadmap](ROADMAP.md) | What we're building next |
| [Changelog](../CHANGELOG.md) | What changed |
| [Security](../SECURITY.md) | Threat model, privacy, reporting a vulnerability |
| [Contributing](../CONTRIBUTING.md) | Dev setup, project map, how to add a feature as a module, a role, skill, harness, table or record type |

**Reference, from the CLI itself:** `radar help` lists every command, and `radar schema` lists every record type with its fields and who may set them.
