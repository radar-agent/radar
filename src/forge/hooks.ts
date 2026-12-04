// Webhooks from your git hosts: a hint to read sooner. When a PR changes (a review, a comment, a check, a push), the host
// tells Radar and the PR follower reads at once instead of at its next minute. Polling stays the source of truth: a
// webhook that never arrives, or arrives twice, changes nothing but timing.
//
// The conductor listens on hookPort (plain HTTP, every interface; 0 turns it off), only while some host has a webhook
// set up (`radar forge hook <host>`). Every delivery must carry the host's signature: Forgejo's and Gitea's
// X-Forgejo-Signature / X-Gitea-Signature, GitHub's X-Hub-Signature-256 (HMAC-SHA256 of the body with the secret), or
// GitLab's X-Gitlab-Token (the secret itself). Anything else is refused. Plain HTTP because a host on your network
// can't be told to trust the hub's own certificate; the signature, not the channel, is what's checked.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Db } from "../data/db.ts";
import { event } from "../data/db.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { readSecret } from "../secrets/vault.ts";
import { type ForgeHost, normalForgeHost } from "./hosts.ts";

export const newHookSecret = () => randomBytes(24).toString("hex");

/** Whether a delivery's signature matches the secret. */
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

/** Starts the listener when some host has a webhook; `soon` is told about each valid delivery. Null when none has. */
export function startHooks(
  c: { db: Db; home: Home; log: Logger; cfg: { hookPort: number; forges: ForgeHost[] } },
  soon: () => void,
): Promise<{ port: number; close: () => void } | null> {
  if (!c.cfg.hookPort || !c.cfg.forges.some((f) => f.hook)) return Promise.resolve(null);
  const server: Server = createServer((req, res) => {
    const m = /^\/forge\/hook\/([^/?]+)\/?(?:\?.*)?$/.exec(req.url ?? "");
    if (req.method !== "POST" || !m) return void res.writeHead(404).end();
    const host = normalForgeHost(decodeURIComponent(m[1] as string));
    const parts: Buffer[] = [];
    let size = 0;
    req.on("data", (d: Buffer) => {
      size += d.length;
      if (size > 5_000_000) req.destroy();
      else parts.push(d);
    });
    req.on("end", () => {
      const body = Buffer.concat(parts);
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
