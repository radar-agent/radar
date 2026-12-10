// `pnpm check:removable [<module> …]`: takes each module out of a scratch copy of Radar, as a person would (its folder
// and its line in src/cli/modules.ts), and checks the rest still builds and starts (docs/ARCHITECTURE.md, "Core and modules").
// No module named: every one listed. The copy is src/ and the config files, with node_modules linked, in a temporary
// directory that's removed afterwards; the smoke run uses a scratch RADAR_HOME.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const LIST = "src/cli/modules.ts";
const LINE = /^\s*\(await import\("\.\.\/([a-z0-9-]+)\/module\.ts"\)\)\.default,\s*$/;

const listText = readFileSync(join(ROOT, LIST), "utf8");
const listed = listText
  .split("\n")
  .map((l) => LINE.exec(l)?.[1])
  .filter((id): id is string => Boolean(id));
const asked = process.argv.slice(2);
const unknown = asked.filter((id) => !listed.includes(id));
if (unknown.length) {
  console.error(`not in ${LIST}: ${unknown.join(", ")} (listed: ${listed.join(", ") || "none"})`);
  process.exit(2);
}
const ids = asked.length ? asked : listed;
if (!ids.length) {
  console.log(`check-removable: no modules in ${LIST} yet`);
  process.exit(0);
}

const run = (cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env) => {
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8", timeout: 10 * 60_000 });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
};

let failed = 0;
for (const id of ids) {
  const dir = mkdtempSync(join(tmpdir(), `radar-without-${id}-`));
  try {
    cpSync(join(ROOT, "src"), join(dir, "src"), { recursive: true });
    for (const f of ["package.json", "tsconfig.json"]) cpSync(join(ROOT, f), join(dir, f));
    for (const d of ["defaults", "node_modules"]) symlinkSync(join(ROOT, d), join(dir, d));
    // Only src/: a module's own tests go with it.
    const ts = JSON.parse(readFileSync(join(dir, "tsconfig.json"), "utf8")) as { include?: string[] };
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ ...ts, include: ["src"] }));
    rmSync(join(dir, "src", id), { recursive: true, force: true });
    writeFileSync(
      join(dir, LIST),
      listText
        .split("\n")
        .filter((l) => LINE.exec(l)?.[1] !== id)
        .join("\n"),
    );
    const checks: [string, ReturnType<typeof run>][] = [["typecheck", run(join(dir, "node_modules", ".bin", "tsc"), ["--noEmit"], dir)]];
    const home = join(dir, "home");
    for (const words of [["help"], ["list"]])
      checks.push([
        `radar ${words.join(" ")}`,
        run(process.execPath, ["src/cli/main.ts", ...words], dir, { ...process.env, RADAR_HOME: home }),
      ]);
    const bad = checks.filter(([, r]) => !r.ok);
    if (bad.length) failed++;
    console.log(`${bad.length ? "✗" : "✓"} without ${id}: ${checks.map(([n, r]) => `${n} ${r.ok ? "ok" : "failed"}`).join(", ")}`);
    for (const [n, r] of bad)
      console.log(
        `  ${n}:\n${r.out
          .split("\n")
          .slice(0, 30)
          .map((l) => `    ${l}`)
          .join("\n")}`,
      );
  } finally {
    if (dir.startsWith(join(tmpdir(), "radar-without-"))) rmSync(dir, { recursive: true, force: true });
  }
}
process.exit(failed ? 1 : 0);
