// The services module's commands (src/services/cli/), each service's actions as `radar <id> <verb>`, and its section of
// `radar help`.
import type { Command } from "../cli/command.ts";
import type { Section } from "../cli/help.ts";
import { serviceCommands } from "./cli/actions.ts";
import connect from "./cli/connect.ts";
import mcpAdd from "./cli/mcp/add.ts";
import { mcpCallCommand, mcpToolsCommand } from "./cli/mcp/call.ts";
import mcpList from "./cli/mcp/list.ts";
import mcpLogin from "./cli/mcp/login.ts";
import mcpLogout from "./cli/mcp/logout.ts";
import mcpRemove from "./cli/mcp/remove.ts";
import mcp from "./cli/mcp.ts";
import mcpAuth from "./cli/mcp-auth.ts";
import mcpProxy from "./cli/mcp-proxy.ts";
import mcpRun from "./cli/mcp-run.ts";
import outboxRevise from "./cli/outbox/revise.ts";
import outboxSend from "./cli/outbox/send.ts";
import outboxWithdraw from "./cli/outbox/withdraw.ts";
import outbox from "./cli/outbox.ts";
import servicesRead from "./cli/services/read.ts";
import servicesSet from "./cli/services/set.ts";
import services from "./cli/services.ts";
import { BUILT_IN } from "./index.ts";

export const COMMANDS: Command[] = [
  connect,
  mcp,
  mcpAdd,
  mcpList,
  mcpLogin,
  mcpLogout,
  mcpRemove,
  mcpToolsCommand,
  mcpCallCommand,
  mcpAuth,
  mcpProxy,
  mcpRun,
  outbox,
  outboxSend,
  outboxRevise,
  outboxWithdraw,
  services,
  servicesRead,
  servicesSet,
  ...serviceCommands(BUILT_IN),
];

export const HELP: Section = {
  id: "services",
  flush: true,
  title: "services",
  entries: [
    "connect",
    "connect#2",
    "services set",
    "services set#2",
    "services read",
    "mcp list",
    "mcp add",
    "mcp add#2",
    "mcp add#3",
    "mcp login",
    "mcp logout",
    "mcp remove",
    "mcp tools",
    "mcp call",
    "services set#3",
    "services set#4",
    "outbox",
    "outbox revise",
    "outbox withdraw",
  ],
};
