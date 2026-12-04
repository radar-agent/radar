// Reading a secret from the person: typed with echo off at a terminal, or piped in. Never an argument: those land in
// shell history.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** A value typed with echo off (a terminal), or stdin (a pipe). */
export function readValue(name: string, hidden = true): string {
  if (!process.stdin.isTTY) return readFileSync(0, "utf8");
  process.stderr.write(hidden ? `${name} (typing is hidden; Enter when done): ` : `${name}: `);
  const r = spawnSync("sh", ["-c", hidden ? 'stty -echo; IFS= read -r v; stty echo; printf %s "$v"' : 'IFS= read -r v; printf %s "$v"'], {
    stdio: ["inherit", "pipe", "inherit"],
    encoding: "utf8",
  });
  process.stderr.write("\n");
  return r.stdout ?? "";
}

/** One line typed in raw mode, not shown (a terminal), or all of stdin (a pipe), trimmed. */
export async function readSecretLine(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) {
    let s = "";
    for await (const chunk of process.stdin) s += chunk;
    return s.trim();
  }
  process.stderr.write(prompt);
  return await new Promise((resolve) => {
    let s = "";
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding("utf8");
    const on = (ch: string) => {
      if (ch === "\r" || ch === "\n" || ch === "\u0004") {
        process.stdin.setRawMode(false);
        process.stdin.pause();
        process.stdin.off("data", on);
        process.stderr.write("\n");
        resolve(s.trim());
      } else if (ch === "\u0003") process.exit(130);
      else if (ch === "\u007f") s = s.slice(0, -1);
      else s += ch;
    };
    process.stdin.on("data", on);
  });
}
