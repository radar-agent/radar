### Added

- `radar autonomy`, the autonomy page and Radar's own briefing now list what Radar may change in the workflows you design: their settings at General's ceiling 3, their shape at 4, and below that a draft for you to make live. It was enforced before but not listed.

### Changed

- The docs page for designed workflows is now called **Workflows**, and the page for choosing which role does each stage is **Stage rules**, so the name in the sidebar matches what each page is about. Their addresses are unchanged.
- The web UI's Models page names all four AI coding tools, the Flow page's hint mentions your workflows, and the agent views say Radar "leads" a workstream, the word the docs use.
- The docs now list all ten modules, explain workflows and plugins on How Radar works and the glossary, include the Flow and Plugins pages in the web UI tour, and describe tuning a role's instructions, skills and tools as something Radar already does.

### Fixed

- Where your data goes: the docs said Radar sends nothing anywhere itself. Once a day it downloads public lists of AI models and their benchmark scores (Epoch AI, OpenRouter, models.dev) to learn which model suits which work; those requests carry nothing of yours. The data page, the private-local recipe and the network list now say so, and also list your issue tracker, plugin downloads and workflow webhooks.
