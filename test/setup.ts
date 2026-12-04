// Loaded before every test file (`node --import ./test/setup.ts --test`, package.json), and by test/helpers.ts for a
// file run on its own: no test, and no process a test starts, can reach the person's real Herdr. Its socket points at a
// path that never exists (so `herdrRunning()` is false and every request fails), and its CLI at a binary that doesn't
// exist (so `herdr pane run`, `herdr pane current` and `herdr server` fail). A test that needs Herdr passes a fake.
import { tmpdir } from "node:os";
import { join } from "node:path";

const nowhere = join(tmpdir(), `radar-test-no-herdr-${process.pid}`);
process.env.HERDR_SOCKET_PATH = join(nowhere, "herdr.sock");
process.env.HERDR_BIN_PATH = join(nowhere, "herdr");
// Run from inside a Herdr pane, the suite would otherwise think it's in the person's workspace.
for (const k of Object.keys(process.env))
  if (k.startsWith("HERDR_") && k !== "HERDR_SOCKET_PATH" && k !== "HERDR_BIN_PATH") delete process.env[k];
