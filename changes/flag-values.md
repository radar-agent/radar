### Fixed

- A flag's value that starts with `--` (`--why "--input now arrives typed, so …"`) is read as that value, not as an unknown flag. A flag is a single word (`--name` or `--name=value`); any other word is the value of the flag before it.
