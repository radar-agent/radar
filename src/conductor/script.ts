// A script role's run (src/roles/roles.ts): its commands, in order, in the run's checkout, instead of an agent. Each is
// checked by the policy before it runs, as an agent's shell command is; the first refused or failing command ends the
// run. A script that doesn't hand its ticket back itself gets the hand-back an agent would run.
import { type ChildProcess, spawn } from "node:child_process";

/** `exited`: a command's own exit code ended it (not a refusal or a stop), so `code` is the script's to name. */
export type ScriptEnd = { code: number; why: string; exited?: boolean };

/** The command a script's run ends with when none of its own hands the ticket back. */
export const scriptDone = (role: string, n: number): string =>
  `radar done "$RADAR_TICKET" --handoff ${JSON.stringify(`The ${role} script ran its ${n} command${n === 1 ? "" : "s"}; its output is in the run's log.`)}`;

/** The commands a script role's run runs: its own, then `radar done` unless one of them already hands back. */
export const scriptCommands = (role: string, lines: string[]): string[] =>
  lines.some((l) => /(^|[;&|]\s*)radar\s+done\b/.test(l)) ? lines : [...lines, scriptDone(role, lines.length)];

/** Runs `lines` one by one with `sh -c` in `cwd`. `refused`: why the policy refuses a command, or null; `print`: each
 *  line of output, and each command as it starts; `spawned`: the running command, so the run can stop it; `stopped`:
 *  why the run was stopped, which ends the script before its next command. */
export async function runScript(
  lines: string[],
  o: {
    cwd: string;
    env: Record<string, string>;
    refused: (command: string) => string | null;
    print: (line: string) => void;
    spawned: (child: ChildProcess) => void;
    stopped: () => string | null;
  },
): Promise<ScriptEnd> {
  for (const [i, command] of lines.entries()) {
    const stop = o.stopped();
    if (stop) return { code: 1, why: `stopped before \`${command}\`: ${stop}` };
    const no = o.refused(command);
    o.print(`$ ${command}`);
    if (no) {
      o.print(`✗ refused: ${no}`);
      return { code: 1, why: `command ${i + 1} was refused: \`${command}\`: ${no}` };
    }
    const code = await new Promise<number>((resolve) => {
      const child = spawn("sh", ["-c", command], { cwd: o.cwd, env: o.env, stdio: ["ignore", "pipe", "pipe"] });
      o.spawned(child);
      let buf = "";
      const take = (d: string) => {
        buf += d;
        let nl = buf.indexOf("\n");
        while (nl >= 0) {
          o.print(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
          nl = buf.indexOf("\n");
        }
      };
      child.stdout.setEncoding("utf8").on("data", take);
      child.stderr.setEncoding("utf8").on("data", take);
      child.on("error", () => resolve(127));
      child.on("close", (c, sig) => {
        if (buf) o.print(buf);
        resolve(c ?? (sig ? 128 : 1));
      });
    });
    if (code !== 0) return { code, why: `command ${i + 1} exited with ${code}: \`${command}\``, exited: true };
  }
  return { code: 0, why: "" };
}
