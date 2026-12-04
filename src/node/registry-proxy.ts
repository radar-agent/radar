// Private package registries for worker machines, without their credentials ever leaving the hub (docs/plans/machines.md,
// "Private registries on a node"). A node's install talks to its own loopback door; the door sends the request to the
// hub's /registry/<host>/…; the hub forwards it to https://<host>/… with the credential it already holds for that host
// (radar registry), and streams the answer back.
//
//   - Who may: a run (its token, one ticket at one epoch on one machine), reading (GET and HEAD) only the registries
//     its ticket's repo installs from (the hub clone's .npmrc). Its token dies with the run.
//   - Tarball URLs in package metadata point at the registry itself; the hub rewrites them to come back through the
//     node's door, so the tarballs need no credential on the node either.
//   - Tarballs are immutable: cached on the hub by URL, so every node after the first gets them from the hub. Metadata
//     is never cached, so a new version shows at once.
//   - A registry on the hub's own machine (localhost, 127.0.0.1) is reached over plain HTTP; any other over HTTPS.
//
// No second server (Verdaccio): a few dozen lines on the hub's existing HTTPS server.
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { join } from "node:path";
import type { Db } from "../data/db.ts";
import { loadConfig } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { hubDir, runOf } from "../machines/trust.ts";
import { normalHost, npmrcEntries, registryToken } from "../pool/registries.ts";
import { findRepo } from "../pool/repos.ts";
import { getTicket } from "../tasks/tickets.ts";

const local = (host: string) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/?$/.test(host);

/** Serves /registry/<host>/<rest> for a run on a machine. */
export async function serveRegistry(
  c: { db: Db; home: Home; log: Logger },
  machine: string,
  req: IncomingMessage,
  res: ServerResponse,
  pathAndQuery: string,
): Promise<void> {
  const fail = (status: number, error: string) => {
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error }));
  };
  if (req.method !== "GET" && req.method !== "HEAD") return fail(405, "a worker machine only reads from registries through the hub");
  const m = /^\/registry\/([^/]+)(\/.*)?$/.exec(pathAndQuery);
  if (!m) return fail(404, "no registry in the path");
  const host = normalHost(decodeURIComponent(m[1] as string));
  const rest = m[2] ?? "/";
  const run = runOf(c.db, req.headers["x-radar-run"] as string | undefined);
  if (!run || run.machine !== machine) return fail(403, "only a run on this machine reads registries through the hub");
  const t = getTicket(c.db, run.ticket);
  const repo = t?.repo ? findRepo(c.db, t.repo) : null;
  if (!repo || !npmrcEntries(repo.path).some((e) => e.host === host))
    return fail(403, `${host} isn't a registry ${t?.repo ?? "this ticket's repo"} installs from (its .npmrc)`);
  const token = registryToken(c.home, loadConfig(c.home), c.db, host);
  if (!token.ok)
    return fail(502, `the hub has no credentials for ${host}: ${token.why} (radar registry add ${host.replace(/\/$/, "")} on the hub)`);

  const upstream = `${local(host) ? "http" : "https"}://${host}${rest.replace(/^\//, "")}`;
  const cacheDir = join(hubDir(c.home), "registry-cache");
  const cached = join(cacheDir, createHash("sha256").update(upstream).digest("hex"));
  if (existsSync(cached)) {
    res.writeHead(200, { "content-type": "application/octet-stream", "x-radar-cache": "hit" });
    if (req.method === "HEAD") return void res.end();
    return void createReadStream(cached).pipe(res);
  }
  const door = String(req.headers["x-radar-door"] ?? "");
  const headers: Record<string, string> = {
    authorization: `Bearer ${token.value}`,
    "user-agent": String(req.headers["user-agent"] ?? "radar-hub"),
    "accept-encoding": "identity",
  };
  if (typeof req.headers.accept === "string") headers.accept = req.headers.accept;
  const send = local(host) ? httpRequest : httpsRequest;
  await new Promise<void>((resolve) => {
    const up = send(upstream, { method: req.method, headers, timeout: 120_000 }, (r) => {
      const type = String(r.headers["content-type"] ?? "");
      const status = r.statusCode ?? 502;
      if (status === 200 && /json/.test(type) && door) {
        // Metadata: its tarball URLs point at the registry; send them back through the node's door.
        let body = "";
        r.setEncoding("utf8")
          .on("data", (d: string) => (body += d))
          .on("end", () => {
            const out = body
              .replaceAll(`https://${host}`, `${door}/registry/${host}`)
              .replaceAll(`http://${host}`, `${door}/registry/${host}`);
            res.writeHead(200, { "content-type": type, "content-length": Buffer.byteLength(out) });
            res.end(out);
            resolve();
          });
        return;
      }
      const pass: Record<string, string> = { "content-type": type || "application/octet-stream" };
      if (r.headers["content-length"]) pass["content-length"] = String(r.headers["content-length"]);
      res.writeHead(status, pass);
      if (status === 200 && req.method === "GET" && !/json|html|text/.test(type)) {
        // A tarball: kept for every node after this one.
        mkdirSync(cacheDir, { recursive: true });
        const part = `${cached}.${process.pid}.part`;
        const file = createWriteStream(part);
        r.on("data", (d: Buffer) => file.write(d));
        r.on("end", () =>
          file.end(() => {
            try {
              renameSync(part, cached);
            } catch {
              rmSync(part, { force: true });
            }
          }),
        );
        r.on("error", () => rmSync(part, { force: true }));
      }
      r.pipe(res);
      r.on("end", () => resolve());
      r.on("error", () => resolve());
    });
    up.on("timeout", () => up.destroy(new Error("the registry didn't answer in time")));
    up.on("error", (e) => {
      c.log.warn("hub.registry", `${upstream}: ${e.message}`);
      if (!res.headersSent) fail(502, `couldn't reach ${host}: ${e.message}`);
      else res.end();
      resolve();
    });
    up.end();
  });
}
