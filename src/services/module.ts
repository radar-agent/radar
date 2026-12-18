// Services: what Radar is connected to (Slack, Linear, Google, MCP servers), each an adapter in this folder
// (src/services/README.md). The module gives the lead their briefing, news and MCP servers, polls their sources from
// the conductor, holds outgoing messages in the person's inbox, and brings the commands and the Services page's API.
// Without it Radar connects to nothing outside itself, and everything else works.
import { MODULE_COMMANDS } from "../cli/command.ts";
import { HELP_SECTIONS } from "../cli/help.ts";
import { CONDUCTOR_JOBS } from "../conductor/jobs.ts";
import { BRIEFING, GLANCE, OPERATING, SETUP_PROBLEMS } from "../context/briefing.ts";
import { CAPABILITIES } from "../context/capabilities.ts";
import { event } from "../data/db.ts";
import { MCP_SOURCES } from "../harness/mcp.ts";
import { TOOL_GUARDS } from "../hook/guards.ts";
import { INBOX_SOURCES } from "../inbox/inbox.ts";
import { NEWS } from "../lead/wake.ts";
import type { Module } from "../lib/modules.ts";
import { nowMs } from "../lib/time.ts";
import { NODE_SOURCES } from "../nodes/types.ts";
import { BASH_RULES } from "../policy/policy.ts";
import { UI_ROUTES } from "../ui/routes.ts";
import { servicesBrief } from "./brief.ts";
import { COMMANDS, HELP } from "./cli.ts";
import { outboxItems } from "./inbox.ts";
import { allServices, serviceByMcp } from "./index.ts";
import { mcpNodeTypes, refreshTools } from "./nodes.ts";
import { sourceCtx } from "./pipelines.ts";
import { grantOf, isConnected, mcpServers, optionOf, pollServices, roleGrants, serviceProblems, verbReads } from "./service.ts";
import { ROUTES } from "./web.ts";

/** An MCP tool call's server and tool, or null for any other call. */
const mcpCall = (name: string) => {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return m ? { server: m[1] as string, tool: m[2] as string } : null;
};

/** How the lead uses services, in its operating manual. */
const MANUAL =
  "**Connected services.** Your briefing's *Connected services* lists each service the person has connected (Google, Linear, Slack, an MCP server\u2026): what it gives, the `radar <service> <verb>` commands you may run and any MCP tools you have. Nothing else is connected, so don't offer what isn't listed; `radar connect` shows what could be, and connecting one is the person's. Workers don't reach services: put what a worker needs from one in its brief, and carry results back. On Claude Code you have Artifact tools: publish a page when the person would rather read or share one than scroll the tab, and never put secrets or a customer's data on one. A message held for the person's OK (`radar outbox` lists them) that no longer fits is yours to fix before they decide: `radar outbox revise <id> --body <file|->` replaces its text in place, `radar outbox withdraw <id> --why \"…\"` takes it back. Never file a second one beside it.";

export default {
  id: "services",
  doc: "Connected services (Slack, Linear, Google, MCP servers): their briefing, news, sources, outbox and commands",
  register() {
    MODULE_COMMANDS.add(...COMMANDS);
    HELP_SECTIONS.add(HELP);
    UI_ROUTES.add(...ROUTES);
    INBOX_SOURCES.add({ kind: "outbox", label: "Messages waiting for your OK", items: outboxItems });
    OPERATING.add(MANUAL);
    GLANCE.add(
      '- *Messages waiting for the person*: `radar outbox` (what you held for their OK and what came of each). Until they decide, `radar outbox revise <id> --body <file|-> [--why "…"]` replaces one\'s text in place (also one they sent back) and `radar outbox withdraw <id> --why "…"` takes it back; sending is theirs.',
    );
    BRIEFING.add((c) => servicesBrief(c.db, allServices(c.cfg)));
    SETUP_PROBLEMS.add((c) => serviceProblems(c.db));
    CAPABILITIES.add({
      id: "send",
      area: "Messages",
      title: "Send messages others will read (Slack, email…) without the person's OK",
      means:
        "What Radar writes to other people goes out at once; with ask it waits in your inbox's Messages; a message that appears as you always waits.",
      control: "each service's grant per kind of message: yours to set",
      events: ["service_grant"],
      state: (c) => {
        const grants = allServices(c.cfg)
          .filter((s) => isConnected(c.db, s))
          .flatMap((s) => (s.actions ?? []).filter((a) => a.send).map((a) => ({ s, verb: a.verb, grant: grantOf(c.db, s, a.verb) })));
        const now = grants.length ? grants.map((g) => `${g.s.id} ${g.verb}: ${g.grant}`).join(", ") : "no service connected that sends";
        const auto = grants.filter((g) => g.grant === "auto");
        return auto.length
          ? { on: true, now }
          : {
              on: false,
              now,
              next: grants.length
                ? "the person sets radar services set <id> --grant <verb>=auto"
                : "the person connects a service: radar connect <id>",
            };
      },
    });
    MCP_SOURCES.add((c, role) => mcpServers(c.db, allServices(c.cfg), role, roleGrants(c.home, role).mcp));
    // A service's news: a send's outcome, a message for Radar. Its own words, whoever's actor.
    NEWS.add({ kind: "service_news", text: (p) => `${p.service}: ${String(p.text ?? "")}` });
    // Each tool of a connected MCP server is a workflow node type (mcp/<server>/<tool>@1), from the list kept daily.
    NODE_SOURCES.add(mcpNodeTypes);
    CONDUCTOR_JOBS.add({
      name: "mcp-tools",
      run: (c) => refreshTools(sourceCtx({ db: c.db, home: c.home, cfg: c.cfg, log: c.log, actor: "conductor" }), nowMs()),
    });
    CONDUCTOR_JOBS.add({
      name: "services",
      run: async (c) =>
        void (await pollServices(sourceCtx({ db: c.db, home: c.home, cfg: c.cfg, log: c.log, actor: "conductor" }), allServices(c.cfg))),
    });
    TOOL_GUARDS.add({
      // A service's MCP server set to read-only allows only its reading tools.
      check: (call, c) => {
        const m = mcpCall(call.name);
        const svc = m ? serviceByMcp(m.server, c.cfg) : null;
        if (!m || !svc || (svc.mcp?.reads ?? verbReads)(m.tool)) return null;
        if (!svc.options?.some((o) => o.key === "access") || optionOf(c.db, svc, "access") !== "read") return null;
        return `${svc.name} is set to read-only for agents: ${m.tool} changes things there. Describe the change in your reply or handoff (the person can allow changes: radar services set ${svc.id} --access full)`;
      },
      // A change made through a service's MCP is recorded.
      allowed: (call, c) => {
        const m = mcpCall(call.name);
        if (!m || (serviceByMcp(m.server, c.cfg)?.mcp?.reads ?? verbReads)(m.tool)) return;
        event(c.db, c.actor, "service_call", c.ticket, {
          service: m.server,
          tool: m.tool,
          input: JSON.stringify(call.input).slice(0, 1000),
        });
      },
    });
    BASH_RULES.add(
      {
        test: /\bmcp-(auth|run|proxy)\b/,
        reason: "that's how an agent's MCP connection gets its credential; agents use the server's tools, never its credential",
      },
      {
        test: /\bradar\s+mcp\s+(add|remove|login|logout)\b|\bradar\s+connect\b/,
        reason:
          "removing repos or checkouts, and connecting tools, registries, servers and webhooks (which take credentials), are the person's",
      },
      // Only what the person approved is sent, and only from their inbox (outbox.ts).
      {
        test: /\bradar(?:\s+-\S*(?:\s+[^\s-]\S*)?)*\s+outbox(?:\s+-\S*(?:\s+[^\s-]\S*)?)*\s+send\b/,
        reason: "a held message goes out only when the person approves it in their inbox: tell them it's waiting",
      },
    );
  },
} satisfies Module;
