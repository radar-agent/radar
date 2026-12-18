### Added

- Workflows start and wait on typed events: a task filed, moved or done, a pull request opened or closed, a question answered, another workflow's signal or end, and a message or customer conversation that came in through Slack or Intercom (`service.inbound`). `radar flow events` lists them and each one's fields, and a filter that reads a field an event doesn't have is refused when you save.
- A wait for an event can match on the run's own values (the customer's conversation, the version being released). It still gets an event that came after its run started but before the wait was reached, and one event wakes one wait in a run.
- Plugins can add steps to workflows in `metadata.radar.nodes`: one of the plugin's commands, run outside Radar with its params and inputs as JSON on stdin, or one of its roles as an agent's task.
