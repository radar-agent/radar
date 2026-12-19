### Fixed

- Programs an agent started and left running (a dev server, a file watcher, a test browser) stop when its run ends. They kept running for days after their task, holding ports and memory. Radar finds them by the task and run in their environment, stops them as the agent exits, and sweeps every five minutes for any a worker that died left behind, on this machine and on worker machines.
