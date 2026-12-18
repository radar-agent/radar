// Copies each module's own defaults (src/<module>/defaults/: its roles and skills) beside its compiled code in dist/,
// where the module finds them at run time (DEFAULT_DIRS, from import.meta.url). tsc copies only code.
import { cpSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
for (const m of readdirSync(join(ROOT, "src"), { withFileTypes: true })) {
  const from = join(ROOT, "src", m.name, "defaults");
  if (m.isDirectory() && existsSync(from)) cpSync(from, join(ROOT, "dist", m.name, "defaults"), { recursive: true });
}
