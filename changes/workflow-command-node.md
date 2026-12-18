### Added

- A workflow node type, `core/command`, runs one of Radar's own commands that agents have as tools (`note`, `new`, `ask`, `pr show`, `flow` commands…) with no model, as the workflow's author. Its arguments are checked when you save, and each can come from the run as an input. A command Radar's workflow runs is checked first as Radar's own shell command would be.
