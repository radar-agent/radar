### Fixed

- A push to open or update a pull request no longer fails with "Connection to github.com closed by remote host" when the repo's pre-push hook runs for several minutes. Radar runs the hook first, the way git would (the same arguments, the refs on stdin, the checkout's tools and variables), and connects to your git host only once it passes, so the hook runs once and the connection never sits idle through it.
