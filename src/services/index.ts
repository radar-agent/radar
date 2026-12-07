// Every service Radar knows: the built-in ones (a folder each) and the person's MCP servers (config's mcpServers). The
// only module outside a service's folder that imports it.
import type { Config } from "../lib/config.ts";
import { customServices } from "./custom.ts";
import { googleService } from "./google/index.ts";
import { intercomService } from "./intercom/index.ts";
import { linearService } from "./linear/index.ts";
import type { Service } from "./service.ts";
import { slackService } from "./slack/index.ts";

export const BUILT_IN: Service[] = [googleService, slackService, intercomService, linearService];
export const allServices = (cfg: Pick<Config, "mcpServers">): Service[] => [...BUILT_IN, ...customServices(cfg)];
export const serviceById = (id: string, cfg: Pick<Config, "mcpServers">) => allServices(cfg).find((s) => s.id === id) ?? null;
/** The service whose MCP server is named `name` (`mcp__<name>__…`). */
export const serviceByMcp = (name: string, cfg: Pick<Config, "mcpServers">) => allServices(cfg).find((s) => s.mcp?.name === name) ?? null;
