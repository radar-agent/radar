// A machine-wide named lock (mkdir is atomic), with stale-holder recovery by pid. Used to serialize dependency
// installs: package managers' shared stores can corrupt under concurrent writers (pnpm's ENOTEMPTY races).

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { nowMs } from "./time.ts";

/** Whether process `pid` is running (on this machine; one owned by another user counts). */
export const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Takes the lock, or says how long to wait before trying again (null: taken). */
function tryTake(path: string, deadline: number, name: string): boolean {
  try {
    mkdirSync(path);
    writeFileSync(join(path, "pid"), String(process.pid));
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    let holder = 0;
    try {
      holder = Number(readFileSync(join(path, "pid"), "utf8"));
    } catch {}
    if (holder && !pidAlive(holder)) {
      rmSync(path, { recursive: true, force: true });
      return tryTake(path, deadline, name);
    }
    if (nowMs() > deadline) throw new Error(`timed out waiting for lock ${name} (held by pid ${holder})`);
    return false;
  }
}

/** withLock for async work: waits without blocking the event loop. */
export async function withLockAsync<T>(dir: string, name: string, fn: () => Promise<T>, o: { waitMs?: number } = {}): Promise<T> {
  const path = join(dir, `${name}.lock`);
  const deadline = nowMs() + (o.waitMs ?? 60_000);
  while (!tryTake(path, deadline, name)) await new Promise((r) => setTimeout(r, 100));
  try {
    return await fn();
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
}

export function withLock<T>(dir: string, name: string, fn: () => T, o: { waitMs?: number; onWait?: () => void } = {}): T {
  const path = join(dir, `${name}.lock`);
  const deadline = nowMs() + (o.waitMs ?? 30 * 60_000);
  let told = false;
  for (;;) {
    try {
      mkdirSync(path);
      writeFileSync(join(path, "pid"), String(process.pid));
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      let holder = 0;
      try {
        holder = Number(readFileSync(join(path, "pid"), "utf8"));
      } catch {}
      if (holder && !pidAlive(holder)) {
        rmSync(path, { recursive: true, force: true });
        continue;
      }
      if (nowMs() > deadline) throw new Error(`timed out waiting for lock ${name} (held by pid ${holder})`);
      if (!told) {
        o.onWait?.();
        told = true;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
}
