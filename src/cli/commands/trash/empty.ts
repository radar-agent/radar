// `radar trash empty`: delete trashed slots slowly (throttled I/O; src/lib/hygiene.ts).
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { defaultHome, ensureHome } from "../../../lib/home.ts";
import { emptyTrash } from "../../../lib/hygiene.ts";
import { createLogger } from "../../../lib/log.ts";
import { BIN } from "../../../lib/self.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "trash empty",
  help: "radar trash empty             delete trashed slots slowly (throttled I/O)",
  context: null, // it may re-run itself at background priority first
  run: () => {
    const home = ensureHome(defaultHome());
    // On macOS, re-run ourselves at background priority: efficiency cores and throttled I/O.
    if (process.platform === "darwin" && !process.env.RADAR_BG && existsSync("/usr/sbin/taskpolicy")) {
      return (
        spawnSync("/usr/sbin/taskpolicy", ["-b", process.execPath, BIN, "trash", "empty"], {
          stdio: "inherit",
          env: { ...process.env, RADAR_BG: "1" },
        }).status ?? 1
      );
    }
    const log = createLogger({ dir: home.logs, proc: "trash", console: "info" });
    const n = emptyTrash(home.trash, log, {
      progress: (k) => process.stderr.write(`\r  ${k.toLocaleString()} entries removed`),
      deleted: () => process.stderr.write("\n"),
    });
    return n ? 0 : out("trash is empty");
  },
});
