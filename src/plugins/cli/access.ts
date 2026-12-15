// `radar plugin approve <name> [--yes]` and `radar plugin revoke <name>`: what a plugin may use of the connected
// services (src/plugins/scopes.ts), approved by the person as an app's scopes are, and taken back.
import { bool, need, UsageError } from "../../cli/args.ts";
import { defineCommand } from "../../cli/command.ts";
import { out } from "../../cli/output.ts";
import type { Db } from "../../data/db.ts";
import { findPlugin, type Plugin } from "../plugins.ts";
import { approval, approveScopes, requestedScopes, revokeScopes, ScopeError, scopeWords, unapproved } from "../scopes.ts";
import { PLUGIN_CONTEXT } from "./check.ts";

const usage = <T>(f: () => T): T => {
  try {
    return f();
  } catch (e) {
    if (e instanceof ScopeError) throw new UsageError(e.message);
    throw e;
  }
};

/** What the plugin asks for, and what's new since the person last approved, as lines. */
export function accessLines(db: Db, p: Plugin): string[] {
  const asks = Object.entries(requestedScopes(p));
  if (!asks.length) return [];
  const before = approval(db, p.name);
  const fresh = Object.entries(unapproved(db, p));
  const lines = [`${p.name} asks to:`, ...asks.map(([id, a]) => `  ${scopeWords(id, a)}`)];
  if (before && fresh.length) lines.push(`New since you approved it: ${fresh.map(([id, a]) => scopeWords(id, a)).join(", ")}.`);
  lines.push(
    "Its commands may then use these whichever role runs them, and nothing else of your services. A message one sends follows your grants for that service (radar services), as Radar's own do.",
  );
  return lines;
}

export const approveCommand = defineCommand({
  name: "plugin approve",
  help: "radar plugin approve <name> [--yes]   what a plugin asks to use of your connected services (read Linear, post to Slack…); --yes approves it. Asked again whenever it asks for more (yours alone)",
  flags: ["yes"],
  context: PLUGIN_CONTEXT,
  run: (c, a) => {
    const name = need(a.pos[0], "a plugin (radar plugin list)");
    const p = findPlugin(c.home, name);
    if (!p) throw new UsageError(`no plugin ${name} (radar plugin list)`);
    const lines = accessLines(c.db, p);
    if (!lines.length) return out(`${name} asks for none of your services: there's nothing to approve.`);
    const pending = Object.keys(unapproved(c.db, p)).length > 0;
    if (!bool(a, "yes"))
      return out(
        [
          ...lines,
          "",
          pending
            ? `Approve it: radar plugin approve ${name} --yes`
            : `You've approved all of it. radar plugin revoke ${name} takes it back.`,
        ].join("\n"),
      );
    if (!pending) return out(`You've already approved what ${name} asks for.`);
    const got = usage(() => approveScopes(c, c.actor, p));
    return out(
      `Approved: ${name} may ${Object.entries(got)
        .map(([id, x]) => scopeWords(id, x))
        .join(", ")}. radar plugin revoke ${name} takes it back.`,
    );
  },
});

export const revokeCommand = defineCommand({
  name: "plugin revoke",
  help: "radar plugin revoke <name>   take back what you approved for a plugin: its commands use none of your services until it's approved again (yours, or your lead's)",
  context: PLUGIN_CONTEXT,
  run: (c, a) => {
    const name = need(a.pos[0], "a plugin (radar plugin list)");
    const changed = usage(() => revokeScopes(c, c.actor, name));
    return out(
      changed
        ? `Taken back: ${name}'s commands use none of your services until radar plugin approve ${name} --yes.`
        : `${name} has nothing approved to take back.`,
    );
  },
});
