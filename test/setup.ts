// Loaded before every test file (package.json) and by test/helpers.ts: no test, and no process a test starts, can
// reach the person's real Herdr. Its socket and its CLI point at paths that never exist, so every request fails.
// A test that needs Herdr passes a fake.
import { tmpdir } from "node:os";
import { join } from "node:path";

const nowhere = join(tmpdir(), `radar-test-no-herdr-${process.pid}`);
process.env.HERDR_SOCKET_PATH = join(nowhere, "herdr.sock");
process.env.HERDR_BIN_PATH = join(nowhere, "herdr");
// Run from inside a Herdr pane, the suite would otherwise think it's in the person's workspace.
for (const k of Object.keys(process.env))
  if (k.startsWith("HERDR_") && k !== "HERDR_SOCKET_PATH" && k !== "HERDR_BIN_PATH") delete process.env[k];
// The modules, as a process started by `radar` has them: loaded after the lines above (a static import would run
// before them).
await import("../src/cli/modules.ts");
