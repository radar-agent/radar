### Fixed

- `radar create belief` and `radar create rule` say what evidence is when it's missing or isn't a ref: refs (`kind:id`), comma-separated, such as `conversation:<date>` for what the person told Radar. Prose given as evidence was split at its commas and refused one piece at a time, which made a working command look broken.
- `radar list beliefs` (or notes, rules, any kind of record) lists those records, as `radar get beliefs` does. It ignored the word and listed tickets.
