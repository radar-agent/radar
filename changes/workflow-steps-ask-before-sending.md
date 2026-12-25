### Changed

- A step in a workflow hands on everything it prints, up to 2 MB, and fails past that. Its output used to be cut to the last 4,000 characters, and the step still ended as done.

### Security

- A script or a plugin's step in a workflow can no longer send a message as you. In a workflow you saved or started, its `radar` commands ran as you, so a reply to a customer went out without waiting for your OK. They now run as Radar, and the reply waits in your inbox.
