// Radar's own version (package.json's), and the version of the protocol between a hub and its worker machines. A hub
// gives work only to a node on the same version: the guardrails are code, so a node on another version would apply
// other rules, and a changed call would fail mid-run.
import { readFileSync } from "node:fs";

export const RADAR_VERSION: string = (
  JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }
).version;

/** Bumped whenever a call between hub and node changes shape. */
export const NODE_PROTOCOL = 2;
