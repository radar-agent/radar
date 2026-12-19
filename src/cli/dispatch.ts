// The dispatcher: reads the words and the global flags, finds the command they name (one file each under
// src/cli/commands/, listed in commands/index.ts), opens the context it runs in and runs it. It loads no module: the
// process's entry (src/cli/main.ts) does, so a module may run a command line in its own process.
import { dropAgentGithub } from "../forge/github/read-token.ts";
import { RADAR_VERSION } from "../lib/version.ts";
import { FORWARDED } from "../node/hub.ts";
import { forwardCli } from "../node/node.ts";
import { type Args, bool, flag, parse, ReadFlags, UsageError } from "./args.ts";
import { badFlags, invoke, resolve } from "./command.ts";
import { commands, ROOT } from "./commands/index.ts";
import { type Ctx, openCtx } from "./context.ts";
import { helpFor, sectionText } from "./help.ts";
import { out } from "./output.ts";

/** Runs one command line (the words after `radar`) in this process: what `radar <argv>` does once the modules are
 *  loaded. Its output goes to this process's stdout and stderr; returns the exit code. */
export async function dispatch(argv: string[]): Promise<number> {
  // Radar's own GitHub calls use the person's login, even run from an agent that reads with a read-only token.
  dropAgentGithub();
  const a = parse(argv);
  if (flag(a, "profile")) process.env.RADAR_PROFILE = flag(a, "profile");
  a.flags.delete("profile");
  const cmd = a.pos[0];
  try {
    // A worker on another machine: the commands that read or change Radar's records run on the hub, as this run
    // (src/node/node.ts). The rest (its hook, `radar deps`) run here.
    if (process.env.RADAR_NODE_URL && process.env.RADAR_RUN_TOKEN && cmd) {
      if (FORWARDED.has(cmd)) {
        let local: Ctx | null = null;
        try {
          local = openCtx("cli", "off");
        } catch {}
        return await forwardCli(
          argv.filter((x) => !x.startsWith("--profile")),
          local,
        );
      }
      // The rest (landing, the person's and the lead's commands) are the hub's, and a worker here has no use for them.
      if (!["hook", "deps", "node", "help", "--help"].includes(cmd))
        throw new UsageError(`radar ${cmd} isn't available on a worker machine: hand back, and say in your handoff what's needed`);
    }
    if (cmd === undefined && bool(a, "version")) return out(RADAR_VERSION);
    let found = cmd === undefined ? { command: ROOT, pos: [] } : resolve(commands(), a.pos);
    if (!found) throw new UsageError(`unknown command ${cmd}`);
    // Flags the command declares as text take their next word whatever it looks like: read the line again with them.
    const declared = found.command.text?.flags;
    if (declared?.length) {
      const again = parse(argv, { values: new Set(declared) });
      again.flags.delete("profile");
      a.pos = again.pos;
      a.flags = again.flags;
      found = resolve(commands(), a.pos) ?? found;
    }
    const { command } = found;
    // `radar <command> --help` shows what it does instead of doing it.
    if (bool(a, "help")) return out(helpFor(commands(), command.name));
    const read = new ReadFlags(a.flags);
    const args: Args = { pos: found.pos, flags: read };
    const bad = badFlags(command, args);
    if (bad) throw new UsageError(bad);
    read.reset();
    const code = await invoke(command, args);
    const ignored = read.ignored();
    if (ignored.length)
      process.stderr.write(
        `radar ${command.name} ignored ${ignored.map((f) => `--${f}`).join(", ")}: it doesn't take ${ignored.length > 1 ? "those" : "that"} here, so the result above isn't filtered or changed by ${ignored.length > 1 ? "them" : "it"} (radar ${command.name} --help)\n`,
      );
    return code;
  } catch (e) {
    if (e instanceof UsageError) {
      const why = e.message.trim() || "that command line isn't one it takes";
      process.stderr.write(`radar: ${why}${e.section ? sectionText(commands(), e.section) : ""}\n(run radar help)\n`);
      return 2;
    }
    process.stderr.write(`radar: ${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
}
