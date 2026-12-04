#!/usr/bin/env node
// Entry point. Runs the compiled build when present (package installs), otherwise the TypeScript source directly
// (Node strips types natively, so a git checkout needs no build step).
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Radar needs Node 26 (Temporal, type stripping). Say so plainly, before an older Node fails on the first module.
const major = Number(process.versions.node.split(".")[0]);
if (major < 26) {
  process.stderr.write(
    `Radar needs Node 26 or newer; this is Node ${process.versions.node}. Install Node 26 (https://nodejs.org), then run radar again.\n`,
  );
  process.exit(1);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const built = join(root, "dist", "cli", "main.js");
const { main } = await import(existsSync(built) ? built : join(root, "src", "cli", "main.ts"));
process.exitCode = await main(process.argv.slice(2));
