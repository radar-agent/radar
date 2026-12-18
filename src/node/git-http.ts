// Git over HTTP on the hub: worker machines fetch their starting commits from the hub's clones and push their ticket
// branches back to them, so the hub keeps every branch and only the hub talks to the forge. This hands each request
// to git's own `git http-backend` (the smart protocol, as a CGI), behind the machine's token.
//
// A machine may push only the branches of tickets it's working on now: a pre-receive hook refuses the rest.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { Db } from "../data/db.ts";
import type { Home } from "../lib/home.ts";
import { safeGitEnv } from "../lib/run.ts";
import { nowMs } from "../lib/time.ts";
import { hubDir } from "../machines/trust.ts";
import { commonDir } from "../pool/git.ts";
import { findRepo, type Repo } from "../pool/repos.ts";
import { pushableRefs } from "./assign.ts";

const PRE_RECEIVE = `#!/bin/sh
# Radar: a worker machine pushes only the branches of the tickets it's working on.
while read old new ref; do
  case " $RADAR_PUSHABLE " in
    *" $ref "*) ;;
    *) echo "radar: $ref isn't a branch this machine is working on" >&2; exit 1 ;;
  esac
done
`;

function hooksDir(home: Home): string {
  const dir = join(hubDir(home), "git-hooks");
  const hook = join(dir, "pre-receive");
  if (!existsSync(hook)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(hook, PRE_RECEIVE);
    chmodSync(hook, 0o755);
  }
  return dir;
}

/** When each repo last fetched from its forge for a node. */
const fetchedAt = new Map<string, number>();
/** How often a node's fetch has the hub fetch from the forge first. */
export const NODE_FETCH_EVERY_MS = 60_000;

/** Fetches `repo` from its forge (its fetch remote) when that's more than NODE_FETCH_EVERY_MS ago: a node's origin/*
 *  are the hub's copies of the forge's branches (src/node/node.ts, nodeRepo). Never fails the node's request: on an
 *  error or after a minute, the node gets what the hub has. */
async function refreshFromForge(repo: Repo): Promise<void> {
  if (!repo.fetch) return;
  const now = nowMs();
  if (now - (fetchedAt.get(repo.name) ?? 0) < NODE_FETCH_EVERY_MS) return;
  fetchedAt.set(repo.name, now);
  await new Promise<void>((resolve) => {
    const child = spawn("git", ["-C", repo.path, "fetch", "--quiet", "--end-of-options", repo.fetch_remote], {
      stdio: "ignore",
      env: { ...safeGitEnv(process.env), GIT_TERMINAL_PROMPT: "0" },
    });
    const timer = setTimeout(() => child.kill(), 60_000);
    child.on("close", () => {
      clearTimeout(timer);
      resolve();
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** Serves /git/<repo>/<rest> for a machine. Returns false when the path isn't a repo it can reach. */
export async function serveGit(
  c: { db: Db; home: Home },
  machine: string,
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  query: string,
): Promise<boolean> {
  const m = /^\/git\/([a-z0-9][a-z0-9._-]*)(\/.*)$/i.exec(path);
  const repo = m ? findRepo(c.db, m[1] as string) : null;
  const gitDir = repo ? commonDir(repo.path) : null;
  if (!m || !gitDir) return false;
  // A node fetching (its start, or the base to rebase onto) gets the forge's branches as the hub has them: fresh.
  if (repo && m[2] === "/info/refs" && /(^|&)service=git-upload-pack(&|$)/.test(query)) await refreshFromForge(repo);
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    GIT_PROJECT_ROOT: gitDir,
    GIT_HTTP_EXPORT_ALL: "1",
    PATH_INFO: m[2],
    QUERY_STRING: query,
    REQUEST_METHOD: req.method ?? "GET",
    CONTENT_TYPE: req.headers["content-type"] ?? "",
    ...(req.headers["content-length"] ? { CONTENT_LENGTH: String(req.headers["content-length"]) } : {}),
    ...(req.headers["content-encoding"] ? { HTTP_CONTENT_ENCODING: String(req.headers["content-encoding"]) } : {}),
    ...(req.headers["git-protocol"] ? { GIT_PROTOCOL: String(req.headers["git-protocol"]) } : {}),
    REMOTE_USER: machine, // enables receive-pack (pushes) for an authenticated machine
    REMOTE_ADDR: req.socket.remoteAddress ?? "",
    // Only the branches it's working on; and the hub's own repo hooks never run for a node's push.
    RADAR_PUSHABLE: pushableRefs(c.db, machine).join(" "),
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "core.hooksPath",
    GIT_CONFIG_VALUE_0: hooksDir(c.home),
    GIT_CONFIG_KEY_1: "uploadpack.allowAnySHA1InWant",
    GIT_CONFIG_VALUE_1: "true",
  };
  await new Promise<void>((resolve) => {
    const child = spawn("git", ["http-backend"], { env, stdio: ["pipe", "pipe", "pipe"] });
    req.pipe(child.stdin);
    let head = Buffer.alloc(0);
    let started = false;
    child.stdout.on("data", (d: Buffer) => {
      if (started) return void res.write(d);
      head = Buffer.concat([head, d]);
      const at = head.indexOf("\r\n\r\n") >= 0 ? head.indexOf("\r\n\r\n") : head.indexOf("\n\n");
      if (at < 0) return;
      const sep = head.indexOf("\r\n\r\n") >= 0 ? 4 : 2;
      const headers: Record<string, string> = {};
      let status = 200;
      for (const line of head.subarray(0, at).toString("utf8").split(/\r?\n/)) {
        const i = line.indexOf(":");
        if (i < 0) continue;
        const k = line.slice(0, i).trim();
        const v = line.slice(i + 1).trim();
        if (k.toLowerCase() === "status") status = Number.parseInt(v, 10) || 200;
        else headers[k] = v;
      }
      res.writeHead(status, headers);
      started = true;
      res.write(head.subarray(at + sep));
    });
    child.stderr.on("data", () => {});
    child.on("close", () => {
      if (!started) res.writeHead(502).end("git http-backend gave no answer");
      else res.end();
      resolve();
    });
  });
  return true;
}
