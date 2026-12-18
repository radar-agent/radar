### Fixed

- **`radar pr rerequest 120 priya` asks priya to review pull request 120.** A pull request given by its number alone was read as the reviewer's login, so the command asked your git host for a reviewer named "120" and failed. A number alone now names the pull request; write a login that is all digits as `@1234`.
