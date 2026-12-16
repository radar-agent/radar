// Services on the command line: each built-in service's actions as `radar <id> <verb>`, and `radar <id>` listing them.
// The commands are made from the services' own definitions (src/services/), so a service adds commands without a file
// here; `radar help` places them in its services section.
import { spawn } from "node:child_process";
import { UsageError } from "../../cli/args.ts";
import { type Command, defineCommand } from "../../cli/command.ts";
import type { Ctx } from "../../cli/context.ts";
import { out } from "../../cli/output.ts";
import { readValue } from "../../cli/prompt.ts";
import { runAction } from "../actions.ts";
import { type Service, type ServiceCtx, ServiceError, type SetupIO } from "../service.ts";

/** A service's context for the command running now: the role an agent runs as, or null for the person. */
export const serviceCtx = (c: Ctx): ServiceCtx => ({
  db: c.db,
  home: c.home,
  cfg: c.cfg,
  log: c.log,
  actor: c.actor,
  role: process.env.RADAR_ROLE ?? null,
});

/** A ServiceError is the person's to read as it is, without a stack. */
export async function asUsage<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    if (e instanceof ServiceError) throw new UsageError(e.message);
    throw e;
  }
}

const openUrl = (url: string) => {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  spawn(cmd, args, { stdio: "ignore", detached: true }).unref();
};

/** The terminal, for a service's setup. */
export const terminalIO: SetupIO = {
  say: (text) => process.stderr.write(text.endsWith("\n") ? text : `${text}\n`),
  ask: (label, secret = false) => readValue(label, secret),
  open: openUrl,
  interactive: !!process.stdin.isTTY,
};

/** Every built-in service's commands: one per action, and the service's name on its own (hidden) listing them. */
export function serviceCommands(services: Service[]): Command[] {
  return services.flatMap((s) => {
    const acts = s.actions ?? [];
    if (!acts.length) return [];
    const helpOf = (help: string | string[]) => (typeof help === "string" ? [help] : help);
    return [
      defineCommand({
        name: s.id,
        hidden: true,
        context: { proc: "cli", console: "off" },
        run: () => {
          throw new UsageError(
            `radar ${s.id} <${acts.map((x) => x.verb).join("|")}>\n${acts
              .flatMap((x) => helpOf(x.help))
              .map((h) => `  ${h}`)
              .join("\n")}`,
          );
        },
      }),
      ...acts.map((act) =>
        defineCommand({
          name: `${s.id} ${act.verb}`,
          help: act.help,
          ...(act.text ? { text: act.text } : {}),
          group: "services",
          context: { proc: "cli", console: "off" },
          run: async (c, a) => out(await asUsage(() => runAction(serviceCtx(c), s, act.verb, a))),
        }),
      ),
    ];
  });
}
