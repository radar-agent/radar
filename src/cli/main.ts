// `radar`: the command line. Loads the modules, then runs the command the words name (src/cli/dispatch.ts). Every
// command is a thin layer over the modules; all state is in <home>/radar.db.
import { dispatch } from "./dispatch.ts";
import "./modules.ts";

export const main = dispatch;

// Allow `node src/cli/main.ts ...` directly.
if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = await main(process.argv.slice(2));
