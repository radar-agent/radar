// The plugins module in the web UI: the Plugins page's API, each plugin's pictures, and its own pages
// (src/plugins/pages.ts). Read fresh on each request, so a plugin dropped into ~/.radar/plugins/ shows on the next load.
import { existsSync, readFileSync } from "node:fs";
import { extname } from "node:path";
import { isPerson } from "../lib/actor.ts";
import { markdown } from "../render/markdown.ts";
import { HttpError, RawResponse, type RouteRequest, type UiRoute } from "../ui/routes.ts";
import { actions } from "./advice.ts";
import { ConfigError, describeSettings, setSetting } from "./config.ts";
import { checkCtx } from "./context.ts";
import * as sources from "./data/plugin-sources.ts";
import { usedBy } from "./health.ts";
import { listJobs } from "./jobs.ts";
import { isImage, listing } from "./listing.ts";
import { MIME, PAGE_CSP, PAGE_PREFIX, pageFile, pageViews } from "./pages.ts";
import { dataDir, findPlugin, inside, type Plugin, readAll } from "./plugins.ts";
import { checkPlugin } from "./requirements.ts";
import { commandWords, RunError, recentRuns, startRun, stillRunning } from "./runs.ts";
import { approval, approveScopes, requestedScopes, revokeScopes, ScopeError, scopeWords, unapproved } from "./scopes.ts";
import { runsWhat, SourceError, setEnabled } from "./sources.ts";

const NAME = "([a-z0-9][a-z0-9._-]*)";

function pluginOf(r: RouteRequest): Plugin {
  const p = findPlugin(r.c.home, r.params[0] as string);
  if (!p) throw new HttpError(404, `no plugin ${r.params[0]}`);
  return p;
}

const fileUrl = (p: Plugin, rel: string) => `/api/plugins/${p.name}/file/${rel.split("/").map(encodeURIComponent).join("/")}`;

/** What a card on the Plugins page shows. */
function summary(r: RouteRequest, p: Plugin, by: Map<string, string[]>) {
  const l = listing(p);
  const pc = checkPlugin(checkCtx(r.c), p);
  const src = sources.get(r.c.db, p.name);
  return {
    ...l,
    readme: undefined,
    hasReadme: l.readme !== null,
    icon: l.icon ? fileUrl(p, l.icon) : null,
    screenshots: l.screenshots.map((s) => fileUrl(p, s)),
    origin: p.origin,
    overrides: p.overrides,
    enabled: p.enabled,
    kind: p.kind,
    status: pc.status,
    next: actions(pc)[0] ?? null,
    skills: p.skills.map((s) => ({ name: s.name, description: s.description })),
    roles: p.roles.map((x) => x.name),
    servers: p.servers.map((s) => s.local),
    commands: p.bin,
    jobs: (p.manifest.radar.jobs ?? []).map((j) => j.name),
    pages: p.enabled ? pageViews(r.c.home, p, r.sign, (words) => !!stillRunning(r.c.db, p.name, null, words)) : [],
    usedBy: by.get(p.name) ?? [],
    source: src ? { kind: src.kind, source: src.source, ref: src.ref, sha: src.sha, updatedAt: src.updated_at } : null,
    problems: p.problems,
  };
}

/** Its README as HTML, with the pictures it shows from its own folder served from there. */
function readmeHtml(p: Plugin): string | null {
  const md = listing(p).readme;
  if (md === null) return null;
  return markdown(
    md.replace(/(!\[[^\]]*\]\()([^)\s]+)/g, (all, pre: string, url: string) =>
      /^[a-z]+:|^\/|^#/.test(url) || !isImage(url) ? all : `${pre}${fileUrl(p, url.replace(/^\.\//, ""))}`,
    ),
  );
}

function detail(r: RouteRequest, p: Plugin) {
  const pc = checkPlugin(checkCtx(r.c), p);
  return {
    ...summary(r, p, usedBy(r.c.home)),
    readme: listing(p).readme,
    readmeHtml: readmeHtml(p),
    root: p.root,
    data: dataDir(r.c.home, p.name),
    check: pc,
    actions: actions(pc),
    settings: describeSettings(r.c, p.name),
    jobs: listJobs(r.c)
      .filter((j) => j.plugin === p.name)
      .map((j) => ({
        name: j.job.name,
        skill: j.skill,
        brief: j.job.brief,
        every: j.job.every ?? j.job.at ?? j.job.cron ?? null,
        next: j.next,
        problem: j.problem,
        run: j.run,
        lastTicket: j.row?.last_ticket ?? null,
      })),
    runs: runsWhat(p),
    history: recentRuns(r.c.db, p.name, 10),
    access: accessOf(r, p),
    person: isPerson(r.actor),
  };
}

/** What the plugin asks to use of the person's services, what's new since they approved, and who approved it. */
function accessOf(r: RouteRequest, p: Plugin) {
  const fresh = unapproved(r.c.db, p);
  const ok = approval(r.c.db, p.name);
  return {
    asks: Object.entries(requestedScopes(p)).map(([service, access]) => ({
      service,
      access,
      words: scopeWords(service, access),
      fresh: service in fresh,
    })),
    pending: Object.keys(fresh).length > 0,
    approved: ok ? { by: ok.by.replace(/^human:/, ""), at: ok.at } : null,
  };
}

const mine = <T>(f: () => T): T => {
  try {
    return f();
  } catch (e) {
    if (e instanceof SourceError || e instanceof ConfigError || e instanceof ScopeError)
      throw new HttpError(e.message.includes("person's") ? 403 : 400, e.message);
    throw e;
  }
};

export const ROUTES: UiRoute[] = [
  {
    method: "GET",
    path: "/api/plugins",
    handle: (r) => {
      const all = readAll(r.c.home);
      const by = usedBy(r.c.home, { jobs: true });
      return { plugins: all.plugins.map((p) => summary(r, p, by)), duplicates: all.duplicates, person: isPerson(r.actor) };
    },
  },
  { method: "GET", path: new RegExp(`/api/plugins/${NAME}`), handle: (r) => detail(r, pluginOf(r)) },
  {
    method: "POST",
    path: new RegExp(`/api/plugins/${NAME}/(on|off)`),
    handle: (r) => {
      const p = pluginOf(r);
      mine(() => setEnabled(r.c, r.actor, p.name, r.params[1] === "on"));
      return detail(r, pluginOf(r));
    },
  },
  {
    method: "POST",
    path: new RegExp(`/api/plugins/${NAME}/(approve|revoke)`),
    handle: (r) => {
      const p = pluginOf(r);
      if (r.params[1] === "approve") mine(() => approveScopes(r.c, r.actor, p));
      else mine(() => revokeScopes(r.c, r.actor, p.name));
      return detail(r, pluginOf(r));
    },
  },
  {
    method: "POST",
    path: new RegExp(`/api/plugins/${NAME}/pages/([a-z0-9-]+)/refresh`),
    handle: (r) => {
      if (!isPerson(r.actor)) throw new HttpError(403, "building a plugin's page from the web UI is the person's");
      const p = pluginOf(r);
      const page = (p.manifest.radar.pages ?? []).find((x) => x.name === r.params[1]);
      if (!page?.refresh) throw new HttpError(404, `${p.name} has no page ${r.params[1]} with a refresh`);
      try {
        startRun(r.c, r.actor, p, commandWords(page.refresh));
      } catch (e) {
        if (e instanceof RunError) throw new HttpError(409, e.message);
        throw e;
      }
      return detail(r, p);
    },
  },
  {
    method: "PATCH",
    path: new RegExp(`/api/plugins/${NAME}/settings`),
    handle: async (r) => {
      const p = pluginOf(r);
      for (const [k, v] of Object.entries(await r.body()))
        mine(() => setSetting(r.c, r.actor, p.name, k, v === null || v === "" ? null : String(v)));
      return detail(r, p);
    },
  },
  {
    // Its icon, screenshots and the pictures its README shows: pictures only, sandboxed, so an SVG can't run as a page.
    method: "GET",
    path: new RegExp(`/api/plugins/${NAME}/file/(.+)`),
    handle: (r) => {
      const p = pluginOf(r);
      const rel = decodeURIComponent(r.params[1] as string);
      const at = inside(p.root, rel);
      if (!at || !isImage(rel) || !existsSync(at)) throw new HttpError(404, "not found");
      return new RawResponse(readFileSync(at), MIME[extname(at).toLowerCase()] ?? "application/octet-stream", {
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      });
    },
  },
  {
    method: "GET",
    path: new RegExp(`${PAGE_PREFIX}([0-9a-f]{32})/${NAME}/([a-z0-9-]+)(?:/(.*))?`),
    open: true,
    handle: (r) => {
      const [sig, plugin, page, rel] = r.params as [string, string, string, string];
      const f = pageFile(r.c.home, sig, plugin, page, rel ?? "", r.sign);
      if (!f) throw new HttpError(404, "not found");
      return new RawResponse(f.body, f.type, { "content-security-policy": PAGE_CSP });
    },
  },
];
