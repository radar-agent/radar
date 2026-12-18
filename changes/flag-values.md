### Fixed

- A reason or text that starts with `--` is read as the value of the flag before it: `--why "--force was wrong"` and `--why "--force"` both keep `--force` as the reason, instead of the second turning into a `--force` flag. This holds for every prose flag (`--why`, `--brief`, `--handoff`, `--body` and the like) and the text flags a command declares (`radar status … --unshipped`), and Radar's checks on agents' commands read the words the same way.
- A workflow's command node, or an agent's Radar tool call, can only pass a command's own arguments: an argument name the command doesn't take is refused, so it can't add a flag the command's arguments were never checked for.
