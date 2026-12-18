// Webhooks from your git hosts: a hint to read PRs now instead of at the next poll. Polling stays the source of truth:
// a webhook that never arrives, or arrives twice, changes nothing but timing. Modules add webhooks of their own under
// /hooks/ (HOOK_ROUTES), each checking its own signature.
//
// The conductor listens on hookPort (plain HTTP, every interface; 0 turns it off) only while some host has a webhook
// set up, or some module's route is wanted. Every delivery must carry the host's signature: X-Forgejo-Signature / X-Gitea-Signature or GitHub's
// X-Hub-Signature-256 (HMAC-SHA256 of the body), or GitLab's X-Gitlab-Token (the secret itself). Plain HTTP because a
// host on your network can't be told to trust the hub's own certificate; the signature is what's checked.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Db } from "../data/db.ts";
import { event } from "../data/db.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { point } from "../lib/modules.ts";
import { readSecret } from "../secrets/vault.ts";
import { type ForgeHost, normalForgeHost } from "./hosts.ts";

export const newHookSecret = () => randomBytes(24).toString("hex");

type HookCtx = { db: Db; home: Home; log: Logger };

/** A webhook a module receives at `/hooks/<path>`. */
export type HookRoute = {
  /** Matched against the whole path after `/hooks/`; its groups are `params`. */
  path: RegExp;
  /** Whether anything is set up to send to it now: the listener starts once one is. */
  wanted: (c: HookCtx) => boolean;
  /** One delivery, its body read whole (5 MB at most): checks its signature, and answers an HTTP status. */
  handle: (c: HookCtx, d: { params: string[]; headers: IncomingMessage["headers"]; body: Buffer; from: string }) => number;
};

export const HOOK_ROUTES = point<HookRoute>("hook-routes");

export function signed(headers: IncomingMessage["headers"], body: Buffer, secret: string): boolean {
  const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const hex = createHmac("sha256", secret).update(body).digest("hex");
  const sig = String(headers["x-forgejo-signature"] ?? headers["x-gitea-signature"] ?? "");
  if (sig) return same(sig.toLowerCase(), hex);
  const gh = String(headers["x-hub-signature-256"] ?? "");
  if (gh) return same(gh.toLowerCase(), `sha256=${hex}`);
  const gl = String(headers["x-gitlab-token"] ?? "");
  if (gl) return same(gl, secret);
  return false;
}

/** What a delivery is about, for the log: its event and repo, never its contents. */
function about(headers: IncomingMessage["headers"], body: Buffer): { event: string; repo: string | null } {
  const ev = String(
    headers["x-forgejo-event"] ?? headers["x-gitea-event"] ?? headers["x-github-event"] ?? headers["x-gitlab-event"] ?? "unknown",
  );
  try {
    const j = JSON.parse(body.toString("utf8")) as { repository?: { full_name?: string }; project?: { path_with_namespace?: string } };
    return { event: ev, repo: j.repository?.full_name ?? j.project?.path_with_namespace ?? null };
  } catch {
    return { event: ev, repo: null };
  }
}

/** Reads a request's body whole, up to 5 MB (a larger one is dropped). */
function readBody(req: IncomingMessage, done: (body: Buffer) => void): void {
  const parts: Buffer[] = [];
  let size = 0;
  req.on("data", (d: Buffer) => {
    size += d.length;
    if (size > 5_000_000) req.destroy();
    else parts.push(d);
  });
  req.on("end", () => done(Buffer.concat(parts)));
}

/** Starts the listener once it's wanted, checking each minute until then; `close` stops both. */
export function keepHooks(
  c: { db: Db; home: Home; log: Logger; cfg: { hookPort: number; forges: ForgeHost[] } },
  soon: () => void,
): { close: () => void } {
  let up: { port: number; close: () => void } | null = null;
  let tried = false;
  const attempt = async () => {
    if (tried) return;
    if (!c.cfg.hookPort || !(c.cfg.forges.some((f) => f.hook) || HOOK_ROUTES.list().some((r) => r.wanted(c)))) return;
    tried = true;
    up = await startHooks(c, soon);
    if (up) c.log.info("forge.hooks_up", `listening for webhooks on port ${up.port}`);
  };
  void attempt();
  const timer = setInterval(() => void attempt(), 60_000);
  timer.unref?.();
  return {
    close: () => {
      clearInterval(timer);
      up?.close();
    },
  };
}

/** Starts the listener when some host has a webhook; `soon` is told about each valid delivery. Null when none has. */
export function startHooks(
  c: { db: Db; home: Home; log: Logger; cfg: { hookPort: number; forges: ForgeHost[] } },
  soon: () => void,
): Promise<{ port: number; close: () => void } | null> {
  if (!c.cfg.hookPort || !(c.cfg.forges.some((f) => f.hook) || HOOK_ROUTES.list().some((r) => r.wanted(c)))) return Promise.resolve(null);
  const server: Server = createServer((req, res) => {
    const path = (req.url ?? "").replace(/\?.*$/, "");
    const own = /^\/hooks\/(.+)$/.exec(path);
    if (req.method === "POST" && own) {
      for (const r of HOOK_ROUTES.list()) {
        const g = r.path.exec(own[1] as string);
        if (!g || g[0] !== own[1]) continue;
        return void readBody(req, (body) => {
          let status = 500;
          try {
            status = r.handle(c, { params: g.slice(1), headers: req.headers, body, from: String(req.socket.remoteAddress ?? "") });
          } catch (e) {
            c.log.warn("hooks.failed", `a webhook to ${path} failed: ${(e as Error).message}`);
          }
          res.writeHead(status).end();
        });
      }
      return void res.writeHead(404).end();
    }
    const m = /^\/forge\/hook\/([^/?]+)\/?$/.exec(path);
    if (req.method !== "POST" || !m) return void res.writeHead(404).end();
    const host = normalForgeHost(decodeURIComponent(m[1] as string));
    readBody(req, (body) => {
      // Each entry for the host (one per account) may have its own secret; any of them signs.
      const secrets = c.cfg.forges
        .filter((f) => normalForgeHost(f.host) === host && f.hook)
        .map((f) => readSecret(c, f.hook as string).value)
        .filter((x): x is string => !!x);
      if (!secrets.some((s) => signed(req.headers, body, s))) {
        c.log.warn("forge.hook_refused", `a webhook for ${host} without a valid signature (from ${req.socket.remoteAddress})`);
        return void res.writeHead(401).end();
      }
      const a = about(req.headers, body);
      event(c.db, `forge:${host}`, "forge_hook", null, { host, event: a.event, repo: a.repo });
      c.log.info("forge.hook", `${host}: ${a.event}${a.repo ? ` on ${a.repo}` : ""}; reading PRs now`);
      soon();
      res.writeHead(204).end();
    });
  });
  return new Promise((resolve) => {
    server.on("error", (e) => {
      c.log.warn(
        "forge.hook_listen",
        `couldn't listen for webhooks on port ${c.cfg.hookPort}: ${e.message}; PRs are still read every minute`,
      );
      resolve(null);
    });
    server.listen(c.cfg.hookPort, "0.0.0.0", () => {
      const a = server.address();
      resolve({ port: typeof a === "object" && a ? a.port : c.cfg.hookPort, close: () => server.close() });
    });
  });
}
