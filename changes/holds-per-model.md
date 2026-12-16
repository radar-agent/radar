### Added

- A usage limit that is one model's own now holds only that model on its connection. When the agent says to switch to another model (Grok Build on a Cursor plan says "Switch to Auto or Composer"), Radar holds `grok/cursor/grok-4.7` alone, and roles whose list goes on to another model on the same plan keep working there. `radar resume <connection>/<model>` ends one model's hold; `radar now`, the briefing, the Models page and Home name the model.

### Changed

- The review gate picks its second reviewer from the reviewer role's own list of configurations, the same way every other start does, so it skips a held model or connection and never runs a model outside the list.

### Fixed

- A run that started before a connection went down and finished well afterwards no longer reads as the connection working again. It no longer lifts the hold early or brings Radar's conversation back to a connection that is still down; only a run that started after the stop and got going counts.
- When a hold ends, one worker goes first again, counted from the moment it is claimed. Runs from before the hold no longer keep that first worker waiting, nor let every waiting worker start at once when one of them ends.
