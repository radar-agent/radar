// The web UI's server: `radar ui`, a foreground process in its own tab like everything else. Plain node:http, no
// framework. It serves one page (ui/ in the app) and a JSON API over the same modules the CLI uses, so every rule holds
// the same way in both.
//
// Safety: it listens on 127.0.0.1 only; every request needs the session token (handed over once in the URL it prints,
// then kept in an HttpOnly, SameSite=Strict cookie); the Host header must be this machine (stops DNS rebinding); and
// anything that changes data must come from this page's own origin (stops cross-site requests).

import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { basename, extname, join, normalize } from "node:path";
import { peek, TellError, tell } from "../conductor/tell.ts";
import { event } from "../data/db.ts";
import { machinesLastSeen } from "../data/queries/home.ts";
import { lastEventSeq, machineWorkers, slotCounts, usageByHarnessRole } from "../data/queries/ui.ts";
import { AckError, acknowledgeInvariants, isPerson, PERSON_ONLY } from "../evals/acks.ts";
import type { ForgeKind } from "../forge/forge.ts";
import { normalForgeHost } from "../forge/hosts.ts";
import { addForge, ForgeSetupError, forgeViews, hookForge, removeForge } from "../forge/manage.ts";
import { testForge } from "../forge/router.ts";
import { applyCatalog, CatalogError, type CatalogOp } from "../harness/catalog.ts";
import { TOOLS } from "../harness/harness.ts";
import { afterCatalog, modelsView, testRoute } from "../harness/models-view.ts";
import { OfferError, probeServer, removeProviderKey, removeServer, saveServer, setProviderKey } from "../harness/offers.ts";
import { discover } from "../harness/registry.ts";
import { RouteError } from "../harness/routes.ts";
import { askAbout, inboxItems, itemContext, type Kind, snooze } from "../inbox/inbox.ts";
import { ensureDropDir } from "../ingest/ingest.ts";
import { FORMATS } from "../ingest/read.ts";
import { LeadChatError, LeadLine, LeadTranscript, leadMessages, seenIn } from "../lead/chat.ts";
import type { LeadIO } from "../lead/deliver.ts";
import { digest } from "../learn/sleep.ts";
import { DEFAULT_CONFIG, loadConfig, patchConfig } from "../lib/config.ts";
import { APP_ROOT } from "../lib/home.ts";
import { listLayered } from "../lib/layers.ts";
import type { Entry } from "../lib/log.ts";
import { nowMs } from "../lib/time.ts";
import { RADAR_VERSION } from "../lib/version.ts";
import { healthRows } from "../machines/health.ts";
import { detectLocal, listMachines, MachineError } from "../machines/machines.ts";
import { addMachine, hubAddresses, revokeMachine, TrustError } from "../machines/trust.ts";
import { allVitals, sampleHubSoon, vitalAlerts } from "../machines/vitals.ts";
import { search } from "../memory/search.ts";
import { health, listRepos, slotsOf } from "../pool/pool.ts";
import { PrError, setShepherd, shepherdDefault, watchedNeedingWork } from "../prs/prs.ts";
import { markdown } from "../render/markdown.ts";
import { type Ctx, operations, perform, RESOURCES, type Record_, ResourceError } from "../resources/registry.ts";
import { loopMetrics } from "../review/learn.ts";
import { createRole, listRoleInfo, type RolePatch, removeRole, restoreRole, roleHistory, setRole } from "../roles/edit.ts";
import { RoleError } from "../roles/roles.ts";
import { allServices, serviceById } from "../services/index.ts";
import { sourceCtx } from "../services/pipelines.ts";
import { checkService, pollServices, ServiceError, serviceView, setOption, setSchedule } from "../services/service.ts";
import { GROUPS, SETTINGS } from "../settings/catalog.ts";
import { listStyles, loadTokens, toCss, toThemeCss } from "../styles/tokens.ts";
import { resumeStream } from "../tasks/autonomy.ts";
import { GENERAL, listStreams, StreamError, streamOf } from "../tasks/streams.ts";
import { blockersOf, listTickets, readyTickets, type Ticket } from "../tasks/tickets.ts";
import { InsightScopeError, insights, parseInsightScope, topRuns } from "../usage/insights.ts";
import { BY, type By, usageReport } from "../usage/report.ts";
import { fleet, SINCE, workerView } from "./fleet.ts";
import { homeSummary } from "./home.ts";
import { parseScope, ScopeError, streamList, streamPage, workGraph } from "./work.ts";

const STATIC = join(APP_ROOT, "ui");
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".json": "application/json",
};
const NOT_BUILT = `<!doctype html><meta charset="utf-8"><title>Radar</title><body style="font:16px system-ui;padding:3rem;max-width:40rem">
<h1>The web UI isn't built yet</h1><p>You're running Radar from a git checkout. Build the UI once:</p><pre>pnpm build:web</pre>
<p>then reload this page. (Working on the UI? <code>pnpm dev:web</code> serves it with live reload; see packages/web/README.md.)</p></body>`;

/** A `lines` query parameter: a whole number from 1 to `max`, else `dflt` (`abc`, 0 or -5 would read a whole file). */
const lines = (v: string | undefined, dflt: number, max: number): number =>
  v && /^\d+$/.test(v) && Number(v) > 0 ? Math.min(max, Number(v)) : dflt;

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** `style` pins the UI to one style (`radar ui --style S`); without it the page wears the uiStyle setting, read on
 *  every load, so changing it in Settings shows on the next refresh, no restart. */
export type UiOpts = {
  port: number;
  host?: string;
  style?: string;
  token?: string;
  /** How the Radar panel reaches Radar's tab (src/lead/chat.ts): Herdr from `radar ui`, a fake in tests. Without one,
   *  messages from the panel wait in its queue and the panel says the tabs can't be seen. */
  leadIO?: LeadIO | null;
};

/** The UI's session token, kept in the home (owner-only) so a restart doesn't lock out a page that's already open. */
function uiToken(root: string): string {
  const file = join(root, "ui-token");
  try {
    const t = readFileSync(file, "utf8").trim();
    if (t.length >= 32) return t;
  } catch {}
  const t = randomBytes(24).toString("base64url");
  writeFileSync(file, `${t}\n`, { mode: 0o600 });
  return t;
}

/** The board's columns, derived (never stored): what's running, waiting on you, ready, waiting on something, and the
 *  rest. With `stream`, only that stream's tickets (`general`: those no stream matches). */
function board(c: Ctx, stream?: string) {
  const now = nowMs();
  const streams = listStreams(c.db);
  const want = stream === GENERAL ? null : stream;
  const inStream = (t: Ticket) => stream === undefined || streamOf(c.db, t, streams).stream === want;
  const ready = new Set(readyTickets(c.db, now).map((t) => t.id));
  const card = (t: Ticket) => ({
    id: t.id,
    title: t.title,
    repo: t.repo,
    priority: t.priority,
    status: t.status,
    role: t.role,
    labels: t.labels,
    attempts: t.attempts,
    blockedBy: t.status === "todo" || t.status === "backlog" ? blockersOf(c.db, t.id).map((b) => b.id) : [],
    deferred: t.defer_until && t.defer_until > now ? t.defer_until : null,
    error: t.last_error,
    updated: t.updated_at,
  });
  const open = listTickets(c.db, { status: ["todo", "in_progress", "review", "backlog"] }).filter(inStream);
  const done = listTickets(c.db, { status: ["done", "cancelled"] })
    .sort((a, b) => b.updated_at - a.updated_at)
    .filter(inStream)
    .slice(0, 30);
  return {
    running: open.filter((t) => t.status === "in_progress").map(card),
    review: open.filter((t) => t.status === "review").map(card),
    ready: open.filter((t) => ready.has(t.id)).map(card),
    waiting: open.filter((t) => t.status === "todo" && !ready.has(t.id)).map(card),
    backlog: open.filter((t) => t.status === "backlog").map(card),
    done: done.map(card),
  };
}

function logs(c: Ctx, lines: number, proc?: string, task?: string): Entry[] {
  const dir = c.home.logs;
  if (!existsSync(dir)) return [];
  const all: Entry[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".jsonl"))) {
    const text = readFileSync(join(dir, f), "utf8");
    for (const l of text.split("\n").slice(-2000)) {
      if (!l) continue;
      try {
        const e = JSON.parse(l) as Entry;
        if ((!proc || e.proc === proc) && (!task || e.task === task)) all.push(e);
      } catch {}
    }
  }
  return all.sort((a, b) => a.ts.localeCompare(b.ts)).slice(-lines);
}

function usage(c: Ctx) {
  return usageByHarnessRole(c.db);
}

/** Adds rendered HTML for the markdown fields a page shows, so the page never renders untrusted markdown itself. */
function withHtml(resource: string, rec: Record_): Record_ {
  const md = (v: unknown) => (typeof v === "string" && v ? markdown(v) : null);
  if (resource === "ticket") return { ...rec, _html: { brief: md(rec.brief), handoff: md(rec.handoff), context: md(rec.context) } };
  if (resource === "note") return { ...rec, _html: { body: md(rec.body) } };
  if (resource === "journal") return { ...rec, _html: { body: md(rec.body), context: md(rec.context), why: md(rec.why) } };
  if (resource === "draft") return { ...rec, _html: { text: md(rec.text) } };
  if (resource === "source") return { ...rec, _html: { content: md(rec.content) } };
  return rec;
}

async function body(req: IncomingMessage, limit = 2_000_000): Promise<Record<string, unknown>> {
  let s = "";
  for await (const chunk of req) {
    s += chunk;
    if (s.length > limit) throw new HttpError(413, "too large");
  }
  if (!s) return {};
  try {
    return JSON.parse(s);
  } catch {
    throw new HttpError(400, "body isn't JSON");
  }
}

const json = (res: ServerResponse, status: number, data: unknown) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
};

export function startUi(c: Ctx, o: UiOpts): Promise<{ url: string; close: () => void }> {
  const token = o.token ?? process.env.RADAR_UI_TOKEN ?? uiToken(c.home.root);
  const host = o.host ?? "127.0.0.1";
  const tokenBuf = Buffer.from(token);
  const ok = (t: string | undefined) => !!t && t.length === token.length && timingSafeEqual(Buffer.from(t), tokenBuf);
  const cookieToken = (req: IncomingMessage) => /(?:^|;\s*)radar_ui=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
  // The style the page wears: the pinned one, else the uiStyle setting as it is now. One that's gone or broken falls
  // back to radar's own, so a bad setting never leaves the page unstyled.
  const styleNow = () => o.style ?? loadConfig(c.home).uiStyle;
  const styleTokens = () => {
    try {
      return loadTokens(c.home, styleNow());
    } catch (e) {
      c.log.warn("ui.style", `${(e as Error).message}; showing the radar style`);
      return loadTokens(c.home, "radar");
    }
  };
  const sse = new Set<ServerResponse>();
  // Talking to Radar (src/lead/chat.ts): the person's messages into its tab, its conversation read back.
  const lead = new LeadLine({ db: c.db, log: c.log }, o.leadIO ?? null);
  const transcript = new LeadTranscript(c);
  let lastSeq = lastEventSeq(c.db);
  let ticks = 0;
  const tick = setInterval(() => {
    const s = lastEventSeq(c.db);
    if (s !== lastSeq) {
      lastSeq = s;
      for (const r of sse) r.write(`event: change\ndata: ${s}\n\n`);
    }
    // Radar's conversation grew: the panel reads it again. Messages waiting for Radar go in once it's at rest.
    if (sse.size && transcript.changed()) for (const r of sse) r.write("event: lead\ndata: 1\n\n");
    if (++ticks % 2 === 0) lead.deliver().catch((e: Error) => c.log.warn("lead.deliver", e.message));
  }, 1000);

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://${host}`);
      const port = (server.address() as { port: number }).port;
      const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
      if (!allowedHosts.includes(req.headers.host ?? "")) throw new HttpError(421, "wrong host");
      // First visit: trade the token in the URL for a cookie, then drop it from the address bar.
      if (url.searchParams.has("token")) {
        if (!ok(url.searchParams.get("token") ?? undefined)) throw new HttpError(401, "bad token");
        res.writeHead(303, { "set-cookie": `radar_ui=${token}; HttpOnly; SameSite=Strict; Path=/`, location: "/" });
        return res.end();
      }
      if (!ok(cookieToken(req))) {
        res.writeHead(401, { "content-type": "text/plain" });
        return res.end("Open Radar's UI with the link `radar ui` printed (it carries a one-time token).");
      }
      const mutating = req.method !== "GET" && req.method !== "HEAD";
      if (mutating && req.headers.origin && !allowedHosts.map((h) => `http://${h}`).includes(req.headers.origin))
        throw new HttpError(403, "cross-site request");
      const path = url.pathname;
      const q = Object.fromEntries(url.searchParams);
      const uc = { ...c, actor: `${c.actor} via ui` };

      if (path === "/api/stream") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
        res.write(`event: hello\ndata: ${lastSeq}\n\n`);
        sse.add(res);
        req.on("close", () => sse.delete(res));
        return;
      }
      if (path === "/style.css") {
        res.writeHead(200, { "content-type": "text/css; charset=utf-8", "cache-control": "no-store" });
        return res.end(toCss(styleTokens()));
      }
      if (path === "/theme.css") {
        res.writeHead(200, { "content-type": "text/css; charset=utf-8", "cache-control": "no-store" });
        return res.end(toThemeCss(styleTokens()));
      }
      if (path === "/api/meta")
        return json(res, 200, { style: styleNow(), pinned: Boolean(o.style), profile: c.home.profile, home: c.home.root, actor: uc.actor });
      if (path === "/api/schema")
        return json(
          res,
          200,
          RESOURCES.map((r) => ({
            name: r.name,
            plural: r.plural,
            doc: r.doc,
            id: r.id,
            columns: r.columns,
            filters: r.filters,
            operations: operations(r),
            fields: r.fields,
          })),
        );
      // Every setting explained (src/settings/catalog.ts), with defaults for those config.json lacks.
      if (path === "/api/settings")
        return json(res, 200, {
          groups: GROUPS,
          settings: SETTINGS.map((s) => (s.key === "uiStyle" ? { ...s, choices: styleChoices(c.home) } : s)),
          defaults: DEFAULT_CONFIG,
        });
      // The usage ledger, grouped: what `radar usage --by` prints (src/usage/report.ts).
      if (path === "/api/insights/usage") {
        const by = (q.by ?? "role") as By;
        if (!(BY as readonly string[]).includes(by)) throw new HttpError(400, `by is one of ${BY.join(", ")}`);
        const num = (v: string | undefined) => (v && /^\d+$/.test(v) ? Number(v) : undefined);
        return json(
          res,
          200,
          usageReport(c.db, by, {
            since: num(q.since),
            until: num(q.until),
            ticket: q.ticket,
            epoch: num(q.epoch),
            stream: q.stream,
            epic: q.epic,
            role: q.role,
            repo: q.repo,
            kind: q.kind,
          }),
        );
      }
      // The Insights breakdown (src/usage/insights.ts): the same shape for any scope, so every page draws the same cards.
      // The runs that cost most in a scope (a ranking row expanded, a role's costliest), Radar's own sessions included.
      if (path === "/api/insights" || path === "/api/insights/runs") {
        try {
          const scope = parseInsightScope(q.scope, q.since);
          if (path === "/api/insights/runs")
            return json(res, 200, topRuns(c.db, scope, { limit: q.limit && /^\d+$/.test(q.limit) ? Number(q.limit) : 5 }));
          return json(res, 200, insights(c.db, scope));
        } catch (e) {
          if (e instanceof InsightScopeError) throw new HttpError(400, e.message);
          throw e;
        }
      }
      if (path === "/api/board") return json(res, 200, board(c, q.stream || undefined));
      // The fleet (src/ui/fleet.ts): Radar, its workers, their lanes and what passed between them; one stream's with ?stream=.
      if (path === "/api/fleet") {
        if (q.range && !SINCE[q.range]) throw new HttpError(400, `range is one of ${Object.keys(SINCE).join(", ")}`);
        try {
          return json(res, 200, fleet(c.db, { stream: q.stream || undefined, range: q.range || undefined }));
        } catch (e) {
          if (e instanceof ScopeError) throw new HttpError(404, e.message);
          throw e;
        }
      }
      // The home page: the whole system at a glance (src/ui/home.ts).
      if (path === "/api/home") return json(res, 200, homeSummary(c));
      // Acknowledging a broken invariant (src/evals/acks.ts): `{ invariant, through? }` (through: the break the page
      // showed) or `{ all: true }`. The person's only.
      if (path === "/api/invariants/ack" && req.method === "POST") {
        if (!isPerson(uc.actor)) throw new HttpError(403, PERSON_ONLY);
        const b = await body(req);
        const invariant = typeof b.invariant === "string" ? b.invariant.trim() : "";
        if (!b.all && !invariant) throw new HttpError(400, "name an invariant, or all");
        const through = typeof b.through === "number" ? b.through : undefined;
        const acked = acknowledgeInvariants(c.db, uc.actor, b.all ? "all" : [{ invariant, ...(through !== undefined ? { through } : {}) }]);
        return json(res, 200, {
          acknowledged: acked,
          message: acked.length ? `Acknowledged ${acked.map((a) => a.invariant).join(", ")}` : "Already acknowledged",
        });
      }
      // Talking to Radar (src/lead/chat.ts): where its tab stands and the messages sent from here; its conversation;
      // a message for it (typed into its tab when it's at rest, else queued); taking a queued one back.
      if (path === "/api/lead" && req.method === "GET") {
        const r = transcript.read();
        const last = [...r.items].reverse();
        const said = last.find((i) => i.kind === "radar");
        const step = last[0]?.kind === "tool" ? last[0] : null;
        return json(res, 200, {
          status: await lead.status(),
          session: r.session,
          messages: leadMessages(c.db)
            .slice(-30)
            .map((m) => ({ ...m, seen: seenIn(r.items, m) })),
          last: {
            said: said && "text" in said ? said.text.slice(0, 600) : null,
            at: said?.at ?? null,
            step: step ? step.line : null,
            stepAt: step?.at ?? null,
          },
        });
      }
      if (path === "/api/lead/transcript") {
        const r = transcript.read();
        const limit = Math.min(400, Number(q.limit ?? 150) || 150);
        return json(res, 200, {
          session: r.session,
          version: r.version,
          items: r.items.slice(-limit).map((i) => (i.kind === "radar" ? { ...i, html: markdown(i.text) } : i)),
        });
      }
      if (path === "/api/lead/messages" && req.method === "POST") {
        const b = await body(req, 100_000);
        try {
          return json(res, 200, await lead.send(uc.actor, String(b.text ?? "")));
        } catch (e) {
          if (e instanceof LeadChatError) throw new HttpError(400, e.message);
          throw e;
        }
      }
      const leadMsg = /^\/api\/lead\/messages\/([^/]+)$/.exec(path);
      if (leadMsg && req.method === "DELETE") {
        try {
          return json(res, 200, {
            message: "Taken back: it won't go to Radar",
            item: lead.drop(uc.actor, decodeURIComponent(leadMsg[1] as string)),
          });
        } catch (e) {
          if (e instanceof LeadChatError) throw new HttpError(400, e.message);
          throw e;
        }
      }
      // Ending a stream's hold (General's too): `{ name }`. The person's only, as any hold's banner offers it.
      if (path === "/api/streams/resume" && req.method === "POST") {
        if (!isPerson(uc.actor)) throw new HttpError(403, PERSON_ONLY);
        const b = await body(req);
        const name = typeof b.name === "string" ? b.name.trim() : "";
        if (!name) throw new HttpError(400, "name a stream (general: General)");
        try {
          resumeStream({ db: c.db, home: c.home, cfg: c.cfg }, uc.actor, name);
        } catch (e) {
          if (e instanceof StreamError) throw new HttpError(400, e.message);
          throw e;
        }
        return json(res, 200, { message: `Resumed ${name === GENERAL ? "General" : name}: its work starts again` });
      }
      // The work graph (src/ui/work.ts): every ticket in a scope, done ones too; and the workstreams' pages.
      if (path === "/api/graph" || path === "/api/streams" || path.startsWith("/api/streams/")) {
        const doneDays = q.done && /^\d+$/.test(q.done) ? Number(q.done) : undefined;
        try {
          if (path === "/api/graph") return json(res, 200, workGraph(c.db, parseScope(q.scope), { doneDays }));
          if (path === "/api/streams") return json(res, 200, streamList(c.db, c.cfg));
          return json(res, 200, streamPage(c.db, decodeURIComponent(path.slice("/api/streams/".length)), { doneDays, cfg: c.cfg }));
        } catch (e) {
          if (e instanceof ScopeError) throw new HttpError(404, e.message);
          throw e;
        }
      }
      if (path === "/api/inbox")
        return json(
          res,
          200,
          inboxItems(c).map(({ actions, reply, edit, ...i }) => ({
            ...i,
            ...(i.markdown ? { detailHtml: markdown(i.detail) } : {}),
            replyPrompt: reply.prompt,
            ...(edit ? { edit: { prompt: edit.prompt, text: edit.text } } : {}),
            actions: actions.map((a) => ({ key: a.key, label: a.label, confirm: a.confirm ?? null })),
          })),
        );
      if (path === "/api/inbox/context") return json(res, 200, { html: markdown(itemContext(c, q.kind as Kind, q.id ?? "")) });
      if (path === "/api/inbox/snooze" && req.method === "POST") {
        const b = await body(req);
        return json(res, 200, { message: snooze(uc, b.kind as Kind, String(b.id), String(b.until ?? "tomorrow")) });
      }
      if (path === "/api/inbox/ask" && req.method === "POST") {
        const b = await body(req);
        const question = String(b.question ?? "").trim();
        if (!question) throw new HttpError(400, "ask a question");
        const answer = askAbout(uc, b.kind as Kind, String(b.id), question);
        return json(res, 200, { answer, html: markdown(answer) });
      }
      if (path === "/api/inbox/act" && req.method === "POST") {
        const b = await body(req);
        const item = inboxItems(uc).find((i) => i.kind === b.kind && i.id === b.id);
        if (!item) throw new HttpError(404, "that item is gone (it may have been handled already)");
        if (typeof b.reply === "string") {
          if (!b.reply.trim()) throw new HttpError(400, "an empty reply");
          return json(res, 200, { message: item.reply.run(uc, b.reply.trim()) });
        }
        if (typeof b.edit === "string") {
          if (!item.edit) throw new HttpError(400, "this item has nothing to edit");
          if (!b.edit.trim()) throw new HttpError(400, "an empty message");
          return json(res, 200, { message: item.edit.run(uc, b.edit.trim()) });
        }
        const act = item.actions.find((a) => a.key === b.key);
        if (!act) throw new HttpError(404, "no such action on this item");
        return json(res, 200, { message: act.run(uc) });
      }
      if (path === "/api/ingest" && req.method === "POST") {
        // A file dropped on the page goes to the drop folder; the conductor's ingest tab reads it, so this request
        // returns at once instead of waiting a minute for the model.
        const b = await body(req, 40_000_000);
        const name = basename(String(b.name ?? ""))
          .replace(/[^\w.@() -]+/g, "_")
          .slice(0, 120);
        const ext = extname(name).toLowerCase();
        if (!name || !FORMATS.includes(ext)) throw new HttpError(400, `Radar reads ${FORMATS.join(", ")} files`);
        const data = Buffer.from(String(b.data ?? ""), "base64");
        if (data.length < 40) throw new HttpError(400, "that file is empty");
        const dir = ensureDropDir(c.home);
        const tmp = join(dir, `.${randomBytes(4).toString("hex")}.tmp`);
        writeFileSync(tmp, data);
        renameSync(tmp, join(dir, `${nowMs().toString(36)}-${name}`)); // a unique name: two files called notes.txt both arrive
        event(c.db, uc.actor, "file_dropped", null, { file: name, bytes: data.length });
        return json(res, 200, {
          message: `Got ${name}. Radar reads it within a minute or two; what it finds shows up in Memory and the inbox.`,
        });
      }
      // The config is read fresh: an MCP server added with `radar mcp add` shows up without restarting the UI.
      if (path === "/api/services" && req.method === "GET")
        return json(
          res,
          200,
          allServices(loadConfig(c.home)).map((s) => serviceView(c.db, c.cfg, s)),
        );
      const sm = /^\/api\/services\/([a-z0-9-]+)(?:\/(check|read))?$/.exec(path);
      if (sm) {
        const s = serviceById(sm[1] as string, loadConfig(c.home));
        if (!s) throw new HttpError(404, `no service ${sm[1]}`);
        const sc = { db: c.db, home: c.home, cfg: c.cfg, log: c.log, actor: uc.actor };
        if (req.method === "PATCH" && !sm[2]) {
          const { options, ...sched } = (await body(req)) as { options?: Record<string, string> } & Record<string, unknown>;
          try {
            for (const [k, v] of Object.entries(options ?? {})) setOption(c.db, uc.actor, s, k, String(v));
            if (Object.keys(sched).length) setSchedule(c.db, uc.actor, s, sched as never);
          } catch (e) {
            if (e instanceof ServiceError) throw new HttpError(400, e.message);
            throw e;
          }
          return json(res, 200, serviceView(c.db, c.cfg, s));
        }
        if (req.method === "POST" && sm[2] === "check") {
          await checkService(sc, s);
          return json(res, 200, serviceView(c.db, c.cfg, s));
        }
        if (req.method === "POST" && sm[2] === "read") {
          const r = await pollServices(sourceCtx(sc), [s], nowMs(), { force: true });
          return json(res, 200, {
            ...serviceView(c.db, c.cfg, s),
            message: r.found ? `Found ${r.found} new; Radar reads them next` : "Nothing new",
          });
        }
      }
      if (path === "/api/digest") return json(res, 200, digest(c.db));
      if (path === "/api/search")
        return json(res, 200, search(c.db, q.q ?? "", { kinds: q.kind ? q.kind.split(",") : undefined, limit: Number(q.limit ?? 30) }));
      if (path === "/api/usage") return json(res, 200, usage(c));
      if (path === "/api/loop") return json(res, 200, loopMetrics(c.db, Number(q.days ?? 30)));
      if (path === "/api/logs") return json(res, 200, logs(c, lines(q.lines, 200, 1000), q.proc, q.task));
      if (path === "/api/pool")
        return json(
          res,
          200,
          listRepos(c.db).map((r) => ({
            repo: r,
            health: health({ db: c.db, home: c.home, log: c.log, actor: c.actor }, r),
            slots: slotsOf(c.db, r.name),
          })),
        );
      // A worker, live: what it's doing (radar peek), and a message for it between its steps (radar tell).
      const live = /^\/api\/workers\/([^/]+)\/(peek|panel|tell)$/.exec(path);
      if (live) {
        const id = decodeURIComponent(live[1] as string);
        if (live[2] === "peek") return json(res, 200, peek(c, id, lines(q.lines, 60, 400)));
        // The worker panel's view: peek, with its configuration, machine, context, last step and PR (src/ui/fleet.ts).
        if (live[2] === "panel") return json(res, 200, workerView(c, id, lines(q.lines, 60, 400)));
        if (req.method === "POST") {
          tell(c.db, uc.actor, id, String((await body(req)).text ?? ""));
          return json(res, 200, { message: "Sent: it arrives after the worker's next step" });
        }
      }
      // Git hosts (src/forge/manage.ts): connect, test, set up a webhook, remove. A pasted token goes to the vault.
      if (path === "/api/forges" && req.method === "GET")
        return json(res, 200, forgeViews({ ...c, cfg: loadConfig(c.home), actor: uc.actor }));
      if (path === "/api/forges" && req.method === "POST") {
        const b = await body(req);
        const r = addForge(
          { ...c, cfg: loadConfig(c.home), actor: uc.actor },
          {
            host: String(b.host ?? ""),
            kind: String(b.kind ?? "") as ForgeKind,
            ...(b.url ? { url: String(b.url) } : {}),
            ...(b.token ? { token: String(b.token) } : {}),
            ...(b.secret ? { secret: String(b.secret) } : {}),
            ...(b.user ? { user: String(b.user) } : {}),
            ...(Array.isArray(b.owners) && b.owners.length ? { owners: (b.owners as unknown[]).map(String) } : {}),
          },
        );
        return json(res, 200, { message: `${r.entry.host} connected${r.who ? ` as ${r.who}` : ""}` });
      }
      const forgeAt = /^\/api\/forges\/([^/]+)(\/test|\/hook)?$/.exec(path);
      if (forgeAt) {
        const host = decodeURIComponent(forgeAt[1] as string);
        const fc = { ...c, cfg: loadConfig(c.home), actor: uc.actor };
        if (forgeAt[2] === "/test" && req.method === "POST") {
          const entry = fc.cfg.forges.find((f) => normalForgeHost(f.host) === normalForgeHost(host));
          if (!entry) throw new HttpError(404, `${host} isn't connected`);
          const t = testForge(fc, entry);
          return json(res, 200, t.ok ? { ok: true, message: `Connected as ${t.who}` } : { ok: false, message: t.why });
        }
        if (forgeAt[2] === "/hook" && req.method === "POST") return json(res, 200, hookForge(fc, host));
        if (!forgeAt[2] && req.method === "DELETE") {
          removeForge(fc, host);
          return json(res, 200, { message: `${host} removed` });
        }
      }
      if (path === "/api/machines" && req.method === "POST") {
        // Add a worker machine (or renew its pairing): its join code, to run on it (src/machines/trust.ts).
        const cfgNow = loadConfig(c.home);
        const name = String((await body(req)).name ?? "").trim();
        const r = addMachine({ db: c.db, home: c.home, cfg: cfgNow }, uc.actor, name);
        const addresses = cfgNow.hubUrl ? [] : hubAddresses(cfgNow.hubPort);
        return json(res, 200, {
          name,
          code: r.code,
          url: r.url,
          expires: r.expires,
          command: `radar node join ${r.code}`,
          warning:
            addresses.length > 1
              ? `This machine has several addresses (${addresses.join(", ")}) and the code uses the first. If ${name} reaches it by another, set hubUrl in config and make a new code.`
              : null,
        });
      }
      const machineAt = /^\/api\/machines\/([^/]+)$/.exec(path);
      if (machineAt && req.method === "DELETE") {
        revokeMachine(c.db, uc.actor, decodeURIComponent(machineAt[1] as string));
        return json(res, 200, { message: "Removed: its token no longer works, and work it holds comes back when its lease runs out" });
      }
      if (path === "/api/machines" && req.method === "GET") {
        // Each machine with what's live on it: its workers, its checkouts, and (for this one) free memory and models.
        const live = detectLocal();
        const d = discover();
        const workers = machineWorkers(c.db);
        const slots = slotCounts(c.db);
        const cfgNow = loadConfig(c.home);
        const sick = healthRows(c.db).filter((h) => h.retry_at > nowMs());
        const seen = new Map(machinesLastSeen(c.db).map((r) => [r.name, r.last_seen]));
        // Vitals (src/machines/vitals.ts): this machine samples itself here too (at most every 20 s), so the page is
        // current without the conductor; worker machines' come with their polls.
        sampleHubSoon(c.db, c.home.root, cfgNow.budget);
        const vitals = allVitals(c.db);
        const all = listMachines(c.db);
        return json(res, 200, {
          maxWorkers: cfgNow.maxWorkers,
          version: RADAR_VERSION,
          hubPort: cfgNow.hubPort,
          sampledAt: Math.max(0, ...[...vitals.values()].map((v) => v.sample?.at ?? 0)) || null,
          machines: all.map((m) => ({
            ...m,
            last_seen: m.kind === "local" ? nowMs() : (seen.get(m.name) ?? null),
            vitals: vitals.get(m.kind === "local" ? "local" : m.name)?.sample ?? null,
            spark: vitals.get(m.kind === "local" ? "local" : m.name)?.spark ?? [],
            // Why it needs a look: refused work, a repo it can't set up, or its vitals (offline machines aren't judged).
            alerts: m.online
              ? [
                  ...(m.refused ? [`gets no work: ${m.refused}`] : []),
                  ...sick.filter((h) => h.machine === m.name).map((h) => `${h.repo}'s ${h.step} step failed`),
                  ...vitalAlerts(vitals.get(m.kind === "local" ? "local" : m.name)?.sample ?? null),
                ]
              : [],
            unhealthy: sick
              .filter((h) => h.machine === m.name)
              .map((h) => ({ repo: h.repo, step: h.step, retry_at: h.retry_at, last: h.output.split("\n").filter(Boolean).at(-1) ?? "" })),
            live:
              m.kind === "local"
                ? { free_gb: live.free_gb, hostname: live.hostname, detected: { cpus: live.cpus, ram_gb: live.ram_gb, gpu: live.gpu } }
                : null,
            workers: workers.filter((w) => w.machine === m.name),
            checkouts: slots.filter((x) => x.machine === m.name),
            // Every harness, from what its adapter reports (discover reads them all): ready or not, and its connections
            // that are ready.
            models:
              m.kind === "local"
                ? {
                    harnesses: d.harnesses.map((h) => ({
                      name: h.name,
                      label: h.label ?? h.name,
                      installed: h.installed,
                      ready: h.ready,
                      detail: h.detail,
                      connections: h.connections
                        .filter((x) => x.ready)
                        .map((x) => ({ id: x.id, name: x.name, models: x.models, custom: x.custom })),
                    })),
                  }
                : null,
          })),
        });
      }
      // Roles (src/roles/): every one, with what you may set; creating, changing and taking a change back.
      if (path === "/api/roles" && req.method === "GET")
        return json(res, 200, {
          roles: listRoleInfo(c.home),
          tools: TOOLS,
          skills: listLayered(c.home, "skills", { dirs: true }).map((x) => x.name),
          history: roleHistory(c.db).slice(0, 50),
        });
      if (path === "/api/roles" && req.method === "POST") {
        const b = (await body(req)) as RolePatch & { name?: string; from?: string };
        const { name, ...patch } = b;
        return json(res, 200, createRole(c.db, c.home, uc.actor, String(name ?? ""), patch));
      }
      if (path === "/api/roles/restore" && req.method === "POST")
        return json(res, 200, { message: restoreRole(c.db, c.home, uc.actor, Number((await body(req)).seq)) });
      if (path.startsWith("/api/roles/") && (req.method === "PATCH" || req.method === "DELETE")) {
        const name = decodeURIComponent(path.slice("/api/roles/".length));
        if (req.method === "DELETE") return json(res, 200, { message: removeRole(c.db, c.home, uc.actor, name) });
        return json(res, 200, setRole(c.db, c.home, uc.actor, name, (await body(req)) as RolePatch));
      }
      if (path === "/api/models" && req.method === "GET")
        return json(res, 200, modelsView({ ...c, cfg: loadConfig(c.home) }, { refresh: q.refresh === "1" }));
      if (path === "/api/models/catalog" && req.method === "POST") {
        // Switches, picks, caps, notes and added models (src/harness/catalog.ts), saved to config.json.
        const ops = (await body(req)).ops as CatalogOp[];
        const next = applyCatalog(loadConfig(c.home).catalog, Array.isArray(ops) ? ops : []);
        const { changes } = patchConfig(c.home, { catalog: next });
        afterCatalog(Array.isArray(ops) ? ops : []);
        if (Object.keys(changes).length) event(c.db, uc.actor, "config_updated", null, { changes: { catalog: ["…", ops] } });
        return json(res, 200, { message: "Saved" });
      }
      if (path === "/api/models/test" && req.method === "POST")
        return json(res, 200, testRoute({ ...c, cfg: loadConfig(c.home) }, String((await body(req)).route ?? "")));
      if (path === "/api/models/key" && req.method === "POST") {
        const b = await body(req);
        setProviderKey(String(b.provider ?? ""), String(b.key ?? ""));
        event(c.db, uc.actor, "model_key_set", null, { provider: b.provider });
        return json(res, 200, { message: `${b.provider} is ready` });
      }
      if (path.startsWith("/api/models/key/") && req.method === "DELETE") {
        const provider = decodeURIComponent(path.slice("/api/models/key/".length));
        removeProviderKey(provider);
        event(c.db, uc.actor, "model_key_removed", null, { provider });
        return json(res, 200, { message: `Removed ${provider}'s key` });
      }
      if (path === "/api/models/servers/probe" && req.method === "POST") {
        const b = await body(req);
        return json(res, 200, await probeServer(String(b.baseUrl ?? ""), (b.apiKey as string | undefined) ?? null));
      }
      if (path === "/api/models/servers" && req.method === "POST") {
        const b = await body(req);
        saveServer(b as never);
        event(c.db, uc.actor, "model_server_saved", null, {
          id: b.id,
          baseUrl: b.baseUrl,
          models: (b.models as { id: string }[] | undefined)?.map((m) => m.id),
        });
        return json(res, 200, { message: `Saved ${b.name || b.id}` });
      }
      if (path.startsWith("/api/models/servers/") && req.method === "DELETE") {
        const id = decodeURIComponent(path.slice("/api/models/servers/".length));
        removeServer(id);
        event(c.db, uc.actor, "model_server_removed", null, { id });
        return json(res, 200, { message: `Removed ${id}` });
      }
      if (path === "/api/models/resume" && req.method === "POST") {
        event(c.db, uc.actor, "workers_resumed", null, {});
        return json(res, 200, { message: "Holds ended: work starts on every route again" });
      }
      if (path === "/api/prs/default" && req.method === "GET") {
        // Whether new PRs start shepherded, who set it and when, and Radar's PRs left undone while they don't.
        const d = shepherdDefault(c.db, loadConfig(c.home));
        return json(res, 200, { ...d, idle: d.on ? 0 : watchedNeedingWork(c.db).length });
      }
      if (path === "/api/prs/shepherd" && req.method === "POST") {
        // The PRs page's bulk switch: every open PR Radar follows (optionally one repo's), or the ones named.
        const b = await body(req);
        const on = Boolean(b.on);
        const keys = Array.isArray(b.keys) ? (b.keys as unknown[]).map(String) : undefined;
        const r = setShepherd(
          c.db,
          uc.actor,
          on,
          keys ? { keys } : { all: true, ...(typeof b.repo === "string" && b.repo ? { repo: b.repo } : {}) },
        );
        return json(res, 200, {
          ...r,
          message: r.changed.length
            ? `Shepherding ${on ? "on" : "off"} for ${r.changed.length} PR(s)${r.parked.length ? `; ${r.parked.length} queued round(s) back to the backlog` : ""}`
            : `Already ${on ? "on" : "off"}`,
        });
      }
      if (path === "/api/markdown" && req.method === "POST")
        return json(res, 200, { html: markdown(String((await body(req)).text ?? "")) });

      const m = /^\/api\/r\/([a-z]+)(?:\/(.+))?$/.exec(path);
      if (m) {
        const [, name, rawId] = m as unknown as [string, string, string | undefined];
        const id = rawId ? decodeURIComponent(rawId) : undefined;
        const r = RESOURCES.find((x) => x.name === name || x.plural === name);
        if (!r) throw new HttpError(404, `no resource ${name}`);
        if (req.method === "GET" && !id) return json(res, 200, perform(c, r.name, "list", { filter: q }));
        if (req.method === "GET") return json(res, 200, withHtml(r.name, perform(c, r.name, "get", { id }) as Record_));
        if (req.method === "POST") return json(res, 201, perform(uc, r.name, "create", { input: await body(req) }));
        if (req.method === "PATCH")
          return json(res, 200, withHtml(r.name, perform(uc, r.name, "patch", { id, input: await body(req) }) as Record_));
        if (req.method === "DELETE") return json(res, 200, perform(uc, r.name, "delete", { id }));
      }
      if (path.startsWith("/api/")) throw new HttpError(404, "no such endpoint");

      // The page and its assets (the built web package; hashed asset names, so they can be cached for good).
      const rel = path === "/" ? "index.html" : normalize(path).replace(/^\/+/, "");
      if (rel === "logo.svg") {
        res.writeHead(200, { "content-type": TYPES[".svg"] as string });
        return res.end(readFileSync(join(APP_ROOT, "assets", "radar-icon.svg")));
      }
      const file = join(STATIC, rel);
      if (!file.startsWith(`${STATIC}/`)) throw new HttpError(404, "not found");
      if (!existsSync(join(STATIC, "index.html"))) {
        res.writeHead(200, { "content-type": TYPES[".html"] as string });
        return res.end(NOT_BUILT);
      }
      if (!existsSync(file) || rel === "index.html") {
        res.writeHead(200, { "content-type": TYPES[".html"] as string, "cache-control": "no-store" });
        return res.end(readFileSync(join(STATIC, "index.html")));
      }
      res.writeHead(200, {
        "content-type": TYPES[extname(file)] ?? "application/octet-stream",
        "cache-control": rel.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-store",
      });
      return res.end(readFileSync(file));
    } catch (e) {
      const status =
        e instanceof HttpError
          ? e.status
          : e instanceof ResourceError ||
              e instanceof PrError ||
              e instanceof OfferError ||
              e instanceof RouteError ||
              e instanceof CatalogError ||
              e instanceof TellError ||
              e instanceof TrustError ||
              e instanceof MachineError ||
              e instanceof ForgeSetupError ||
              e instanceof RoleError ||
              e instanceof AckError
            ? 400
            : 500;
      if (status === 500) c.log.error("ui.error", (e as Error).stack ?? String(e));
      if (!res.headersSent) json(res, status, { error: (e as Error).message });
      else res.end();
    }
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(o.port, host, () => {
      const port = (server.address() as { port: number }).port;
      resolve({
        url: `http://127.0.0.1:${port}/?token=${token}`,
        close: () => {
          clearInterval(tick);
          for (const r of sse) r.end();
          server.close();
        },
      });
    });
  });
}

/** The styles Radar has (built in, and yours in ~/.radar/styles), as the uiStyle setting's choices. */
export function styleChoices(home: Ctx["home"]): { value: string; label: string; detail: string }[] {
  return listStyles(home).map((st) => ({ value: st.name, label: st.name, detail: st.layer === "app" ? "built in" : "yours" }));
}
