// Private registries on a worker machine (src/node/registry-proxy.ts): the hub forwards a run's registry requests with
// its own credential, so the node never holds one. A stand-in private registry on localhost checks the token.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { request } from "node:https";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { patchConfig } from "../src/lib/config.ts";
import { ensureHome, homeAt } from "../src/lib/home.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { addMachine, newRunToken } from "../src/machines/trust.ts";
import { startHub } from "../src/node/hub.ts";
import { join_, type NodeConf } from "../src/node/node.ts";
import { addRepo } from "../src/pool/pool.ts";
import { installEnv, nodeRegistryEnv } from "../src/pool/registries.ts";
import { claim, createTicket } from "../src/tasks/tickets.ts";
import { g, type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());
const log = consoleLogger("t", "off");

/** A private registry: package metadata whose tarball URL points at itself, and the tarball; both need the token. */
function fakeRegistry(): Promise<{ server: Server; port: number; hits: string[] }> {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    if (req.headers.authorization !== "Bearer hub-secret") return void res.writeHead(401).end("no");
    const port = (server.address() as { port: number }).port;
    if (req.url === "/@acme%2fwidgets") {
      res.writeHead(200, { "content-type": "application/json" });
      return void res.end(
        JSON.stringify({
          name: "@acme/widgets",
          versions: { "1.0.0": { dist: { tarball: `http://127.0.0.1:${port}/@acme/widgets/-/widgets-1.0.0.tgz` } } },
        }),
      );
    }
    if (req.url === "/@acme/widgets/-/widgets-1.0.0.tgz") {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      return void res.end("TARBALL");
    }
    res.writeHead(404).end();
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as { port: number }).port, hits })),
  );
}

function get(
  conf: NodeConf,
  path: string,
  headers: Record<string, string>,
  method = "GET",
): Promise<{ status: number; body: string; headers: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = request(
      new URL(path, conf.hub),
      { method, ca: conf.cert, checkServerIdentity: () => undefined, headers: { authorization: `Bearer ${conf.token}`, ...headers } },
      (res) => {
        let body = "";
        res
          .setEncoding("utf8")
          .on("data", (d: string) => (body += d))
          .on("end", () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("a run on a worker machine reads its repo's private registry through the hub, which adds its own credential", {
  timeout: 30_000,
}, async () => {
  const reg = await fakeRegistry();
  const host = `127.0.0.1:${reg.port}`;
  writeFileSync(join(w.clone, ".npmrc"), `@acme:registry=http://${host}/\n`);
  g(w.clone, "add", ".npmrc");
  g(w.clone, "commit", "-qm", "npmrc");
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  process.env.RADAR_TEST_REGISTRY_TOKEN = "hub-secret";
  patchConfig(w.home, { registries: [{ host, tokenEnv: "RADAR_TEST_REGISTRY_TOKEN" }] });
  const hub = await startHub({ db: w.db, home: w.home, log }, { port: 0, host: "127.0.0.1" });
  try {
    const nodeHome = ensureHome(homeAt(join(w.dir, "node")));
    const { code } = addMachine(
      { db: w.db, home: w.home, cfg: { hubUrl: `https://127.0.0.1:${hub.port}`, hubPort: hub.port } },
      "human:me",
      "box",
    );
    const conf = await join_(nodeHome, code);
    const t = createTicket(w.db, "human:me", { title: "Install", repo: "clone" });
    const { epoch } = claim(w.db, "conductor", t.id, `worker-${t.id}`, w.cfg.leaseMs);
    const run = newRunToken(w.db, t.id, epoch, "box");
    const door = "http://127.0.0.1:5555/s3cret";
    const as = { "x-radar-run": run, "x-radar-door": door };

    // Metadata: forwarded with the hub's token; its tarball URL now comes back through the node's door.
    const meta = await get(conf, `/registry/${encodeURIComponent(host)}/@acme%2fwidgets`, as);
    assert.equal(meta.status, 200);
    assert.equal(
      (JSON.parse(meta.body) as { versions: Record<string, { dist: { tarball: string } }> }).versions["1.0.0"]?.dist.tarball,
      `${door}/registry/${host}/@acme/widgets/-/widgets-1.0.0.tgz`,
    );

    // The tarball, then again from the hub's cache: the registry sees it once.
    const tgz = await get(conf, `/registry/${host}/@acme/widgets/-/widgets-1.0.0.tgz`, as);
    assert.equal(tgz.body, "TARBALL");
    await new Promise((r) => setTimeout(r, 100));
    const again = await get(conf, `/registry/${host}/@acme/widgets/-/widgets-1.0.0.tgz`, as);
    assert.equal(again.body, "TARBALL");
    assert.equal(again.headers["x-radar-cache"], "hit");
    assert.equal(reg.hits.filter((h) => h.includes(".tgz")).length, 1);

    // What a run may not do: read without its token, read a registry its repo doesn't use, or write.
    assert.equal((await get(conf, `/registry/${host}/@acme%2fwidgets`, {})).status, 403);
    assert.match((await get(conf, "/registry/npm.evil.example/x", as)).body, /isn't a registry clone installs from/);
    assert.equal((await get(conf, `/registry/${host}/@acme%2fwidgets`, as, "PUT")).status, 405);
  } finally {
    hub.close();
    reg.server.close();
    delete process.env.RADAR_TEST_REGISTRY_TOKEN;
  }
});

test("a worker machine's installs send each private scope through its door, with the run's token and nothing else", () => {
  writeFileSync(join(w.clone, ".npmrc"), "@acme:registry=https://npm.pkg.github.com/\nregistry=https://registry.npmjs.org/\n");
  const door = "http://127.0.0.1:5555/s3cret";
  assert.deepEqual(nodeRegistryEnv(w.clone, door, "run-token"), {
    "npm_config_@acme:registry": `${door}/registry/npm.pkg.github.com/`,
    "npm_config_//127.0.0.1:5555/s3cret/registry/:_authToken": "run-token",
  });
  const saved = { url: process.env.RADAR_NODE_URL, token: process.env.RADAR_RUN_TOKEN };
  process.env.RADAR_NODE_URL = door;
  process.env.RADAR_RUN_TOKEN = "run-token";
  try {
    const env = installEnv(w.home, { registries: [{ host: "npm.pkg.github.com", tokenEnv: "HOME" }] }, null, w.clone);
    assert.ok(!Object.values(env).includes(process.env.HOME ?? "x"), "no credential of the node's own, even if it has one configured");
    assert.equal(env["npm_config_@acme:registry"], `${door}/registry/npm.pkg.github.com/`);
  } finally {
    if (saved.url === undefined) delete process.env.RADAR_NODE_URL;
    else process.env.RADAR_NODE_URL = saved.url;
    if (saved.token === undefined) delete process.env.RADAR_RUN_TOKEN;
    else process.env.RADAR_RUN_TOKEN = saved.token;
  }
});
