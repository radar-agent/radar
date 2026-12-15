// Running a service's action (`radar <id> <verb>`): who may, whether what it sends waits for the person, and the
// record of what changed. The person may run any; the lead any while the service is connected; another role only a
// read the service names it a reader for. Workers never hold a service's credential, so this is the only way an agent
// reaches one outside an MCP server.
//
// A send goes out at once when the person runs it, or when its grant is auto; with ask it's held in the outbox for
// the person's approval (src/services/outbox.ts); with never it's refused.
import { event } from "../data/db.ts";
import { unwrapProse } from "../lib/prose.ts";
import { hold } from "./outbox.ts";
import { pluginRefused, pluginUse } from "./script-use.ts";
import { type Action, type ActionArgs, grantOf, isConnected, roleGrants, type Service, type ServiceCtx, ServiceError } from "./service.ts";

/** Why `role` may not run the action, or null when it may. A null role is the person. `granted`: the services the
 * role's own file names (src/roles: `services`), whose reads it may run like a reader's. */
export function actionRefused(s: Service, act: Action, role: string | null | undefined, granted: string[] = []): string | null {
  if (!role || role === "lead") return null;
  if (act.access === "read" && (s.readers?.includes(role) || granted.includes(s.id))) return null;
  return `\`radar ${s.id} ${act.verb}\` is your lead's (today, Radar): put what you need from ${s.name} in your handoff or ask it`;
}

/** Runs one of a service's actions as `c.role`, recording each change it makes. */
export async function runAction(c: ServiceCtx, s: Service, verb: string, a: ActionArgs): Promise<string> {
  const act = s.actions?.find((x) => x.verb === verb);
  if (!act)
    throw new ServiceError(
      `${s.name} has no action ${verb}${s.actions?.length ? ` (it has: ${s.actions.map((x) => x.verb).join(", ")})` : ""}`,
    );
  // In a plugin's command, the access the person approved for the plugin decides, not the role running it.
  const refused = pluginUse() ? pluginRefused(s, act.access) : actionRefused(s, act, c.role, roleGrants(c.home, c.role).services);
  if (refused) throw new ServiceError(refused);
  const json = a.flags.has("json");
  if (json && !act.run) throw new ServiceError(`radar ${s.id} ${verb} has no --json: it sends, and says where it went`);
  if (!isConnected(c.db, s)) throw new ServiceError(`${s.name} isn't connected: ${s.connect}`);
  const ticket = process.env.RADAR_TICKET ?? null;
  if (act.send) {
    const grant = c.role ? grantOf(c.db, s, verb) : "auto";
    if (grant === "never")
      throw new ServiceError(`the person doesn't let Radar ${s.id} ${verb} (radar services set ${s.id} --grant ${verb}=ask lets it ask)`);
    // Words someone reads keep one line per paragraph (unwrapProse): Slack, an email or Intercom wraps them to the reader's screen.
    const composed = await act.send.compose(c, a);
    const o = { ...composed, text: unwrapProse(composed.text) };
    if (grant === "ask") {
      const row = hold(c, s, act, o);
      return `Held for the person's OK: ${row.id}, ${o.target}. It's in their inbox; you'll hear when it's sent, edited, sent back with a note, or dropped.`;
    }
    const where = await act.send.deliver(c, o);
    event(c.db, c.actor, "service_call", ticket, { service: s.id, action: verb, result: where.slice(0, 500) });
    return `Sent ${o.target}: ${where}`;
  }
  if (!act.run) throw new ServiceError(`${s.name} ${verb} does nothing`);
  const got = await act.run(c, a);
  const text = typeof got === "string" ? got : got.text;
  if (act.access === "write") event(c.db, c.actor, "service_call", ticket, { service: s.id, action: verb, result: text.slice(0, 500) });
  if (!json) return text;
  if (typeof got === "string") throw new ServiceError(`radar ${s.id} ${verb} has no --json yet: it prints text`);
  return JSON.stringify(got.data, null, 2);
}
