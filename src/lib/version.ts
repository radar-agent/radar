// Radar's own version (package.json's), and the version of the protocol between a hub and its worker machines. A hub
// gives work only to a node on the same version: the guardrails are code, so a node on another version would apply
// other rules, and a changed call would fail mid-run.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE = new URL("../../package.json", import.meta.url);

export const RADAR_VERSION: string = (JSON.parse(readFileSync(PACKAGE, "utf8")) as { version: string }).version;

/** Bumped whenever a call between hub and node changes shape. */
export const NODE_PROTOCOL = 2;

/** The code this process was loaded from as it is on disk now: package.json's version and the newest change in the
 *  tree it runs (src/ in a checkout, dist/ in a package), so a long-running process can tell it no longer matches. */
export function codeStamp(): string {
  const tree = fileURLToPath(new URL("..", import.meta.url));
  let newest = statSync(tree).mtimeMs;
  for (const e of readdirSync(tree, { recursive: true, withFileTypes: true }))
    try {
      newest = Math.max(newest, statSync(join(e.parentPath, e.name)).mtimeMs);
    } catch {} // gone between the listing and the look
  let version = "";
  try {
    version = (JSON.parse(readFileSync(PACKAGE, "utf8")) as { version: string }).version;
  } catch {}
  return `${version}@${newest}`;
}
