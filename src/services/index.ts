// Every service Radar knows: the built-in ones (a module here each), and the MCP servers the person connected
// (config's mcpServers, src/services/custom.ts), which need no change to Radar.
import type { Config } from "../lib/config.ts";
import { codexService } from "./codex.ts";
import { customServices } from "./custom.ts";
import { googleService } from "./google.ts";
import { linearService } from "./linear.ts";
import type { Service } from "./service.ts";

export const BUILT_IN: Service[] = [googleService, codexService, linearService];
export const allServices = (cfg: Pick<Config, "mcpServers">): Service[] => [...BUILT_IN, ...customServices(cfg)];
export const serviceById = (id: string, cfg: Pick<Config, "mcpServers">) => allServices(cfg).find((s) => s.id === id) ?? null;
