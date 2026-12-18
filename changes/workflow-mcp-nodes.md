### Added

- Each tool of an MCP server you connected is a workflow node type, `mcp/<server>/<tool>@1`, that calls the tool with no agent. Its settings are the tool's arguments, checked when you save. Each argument can also come from the run as an input of its own. It hands on what the tool returned (`result`, `text`, and one output per field the tool says it returns), and calls as the workflow's author, exactly as `radar mcp call` would. Radar keeps each server's tools when it lists them, and the conductor lists each connected server's again once a day.
- `radar mcp call … --args -` reads the arguments as a JSON object from stdin.
