// `radar telemetry-sink --harness <name> [--key <session>] -- <command…>`: runs a harness's command with its
// OpenTelemetry received on a local port and kept per session (src/harness/telemetry-sink.ts). Adapters put it in
// front of their commands (kit: withTelemetry); nobody types it.
import { runSink } from "../../harness/telemetry-sink.ts";
import { flag, need } from "../args.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "telemetry-sink",
  hidden: true,
  context: null, // the agent's process: no logger or database of its own
  run: async (a) => {
    const r = await runSink({ harness: need(flag(a, "harness"), "--harness"), key: flag(a, "key") ?? null, argv: a.pos });
    if (r.signal) {
      process.kill(process.pid, r.signal);
      return 128;
    }
    return r.code;
  },
});
