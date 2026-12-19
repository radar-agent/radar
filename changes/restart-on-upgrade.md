### Fixed

- The conductor, the web UI's server and the hub move to a new version of Radar on their own. They kept running the code they started with after an upgrade, while workers and commands ran the new, until you restarted Radar. Each now notices new code, waits until it has stayed unchanged for a minute and loads, and its tab starts it again on it. A source checkout follows your pulls and edits the same way. Your conversation with Radar keeps its code until you restart it, and a workspace opened by an older version picks this up at the next `radar stop` and `radar`.
