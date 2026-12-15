// Plugins (src/plugins/, `radar plugin`): what each adds to Radar (skills, roles, pages, jobs), whether it's on and
// ready here, what it needs and who does what about it, and its own pages, shown in a sandboxed frame.

import { useQueryClient } from "@tanstack/react-query";
import {
  BookOpenTextIcon,
  CableIcon,
  ChartColumnIcon,
  CodeIcon,
  ExternalLinkIcon,
  FileTextIcon,
  type LucideIcon,
  PenLineIcon,
  PuzzleIcon,
  RefreshCwIcon,
  ServerCogIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Empty, Markdown, PageHeader, Skeleton } from "@/components/ui/misc";
import { Switch } from "@/components/ui/switch";
import {
  api,
  type PluginAccess,
  type PluginAction,
  type PluginDetail,
  type PluginPage,
  type PluginRun,
  type PluginStatus,
  type PluginSummary,
  type PluginsView,
  useAction,
  useApi,
} from "@/lib/api";
import { agoText, cn, plural } from "@/lib/utils";

const GLYPH: Record<string, LucideIcon> = {
  reports: FileTextIcon,
  dashboards: ChartColumnIcon,
  writing: PenLineIcon,
  integrations: CableIcon,
  development: CodeIcon,
  operations: ServerCogIcon,
  other: PuzzleIcon,
};
const CATEGORY_LABEL: Record<string, string> = {
  reports: "Reports",
  dashboards: "Dashboards",
  writing: "Writing",
  integrations: "Integrations",
  development: "Development",
  operations: "Operations",
  other: "Other",
};
/** Radar's own green, as in its icon. */
const RADAR_GREEN = "#21cc76";

/** A plugin's icon: its own picture, or a tile in Radar's icon style with its category's glyph in its colour. */
export function PluginIcon({ p, size = 44 }: { p: Pick<PluginSummary, "icon" | "category" | "color" | "displayName">; size?: number }) {
  const tile = { width: size, height: size, borderRadius: size * 0.24 };
  if (p.icon) return <img src={p.icon} alt="" style={tile} className="shrink-0 bg-muted object-cover" />;
  const Glyph = GLYPH[p.category] ?? PuzzleIcon;
  const c = p.color ?? RADAR_GREEN;
  return (
    <div
      aria-hidden
      className="relative grid shrink-0 place-items-center overflow-hidden"
      style={{ ...tile, background: "radial-gradient(circle at 50% 45%, #141616, #070808)", boxShadow: `inset 0 0 0 1px ${c}30` }}
    >
      <div className="absolute rounded-full" style={{ inset: "16%", border: `1px solid ${c}38` }} />
      <div className="absolute rounded-full" style={{ inset: "32%", border: `1px solid ${c}24` }} />
      <Glyph style={{ color: c, filter: `drop-shadow(0 0 ${size / 8}px ${c}aa)` }} size={size * 0.42} strokeWidth={1.75} />
    </div>
  );
}

const STATUS: Record<PluginStatus, { label: string; tone: "signal" | "warning" | "destructive" }> = {
  ready: { label: "ready", tone: "signal" },
  installable: { label: "needs installing", tone: "warning" },
  unavailable: { label: "can't run here", tone: "destructive" },
};

function StateBadges({ p }: { p: Pick<PluginSummary, "enabled" | "status" | "origin" | "overrides"> }) {
  return (
    <>
      {p.enabled ? <Badge variant={STATUS[p.status].tone}>{STATUS[p.status].label}</Badge> : <Badge variant="outline">off</Badge>}
      <Badge variant="outline" title={p.overrides ? "Yours, in place of the built-in plugin of its name" : undefined}>
        {p.origin}
        {p.overrides ? " · replaces built-in" : ""}
      </Badge>
    </>
  );
}

function OnOff({ p, person }: { p: Pick<PluginSummary, "name" | "displayName" | "enabled">; person: boolean }) {
  const flip = useAction(
    (on: boolean) => api(`/api/plugins/${p.name}/${on ? "on" : "off"}`, { method: "POST" }),
    (_r, on) => `${p.displayName} is ${on ? "on" : "off"}`,
  );
  return (
    <Switch
      checked={p.enabled}
      disabled={!person || flip.isPending}
      onCheckedChange={(on) => flip.mutate(on)}
      aria-label={p.enabled ? `Switch ${p.displayName} off` : `Switch ${p.displayName} on`}
      title={p.enabled ? "On: its skills, roles, pages and jobs are used" : "Off: nothing of it is used until it's on again"}
    />
  );
}

/** What it asks to use of the person's services: approved like an app's permissions, and asked again when it asks for more. */
function Access({ plugin, access, person }: { plugin: string; access: PluginAccess; person: boolean }) {
  const act = useAction(
    (what: "approve" | "revoke") => api(`/api/plugins/${plugin}/${what}`, { method: "POST" }),
    (_r, what) => (what === "approve" ? "Approved" : "Taken back"),
  );
  return (
    <Section title="Access" className={access.pending ? "border-warning" : undefined}>
      <p className="mb-2 text-sm text-muted-foreground">
        {access.pending
          ? access.approved
            ? "It asks for more than you approved. It won't run until you approve again."
            : "It asks to use these of your connected services. It won't run until you approve."
          : "Its commands may use these, whichever role runs them, and nothing else of your services."}
      </p>
      <ul className="flex flex-col gap-1 text-sm">
        {access.asks.map((a) => (
          <li key={a.service} className="flex items-center gap-2">
            <span aria-hidden>{access.pending && a.fresh ? "•" : "✓"}</span>
            <span className="first-letter:uppercase">{a.words}</span>
            {access.pending && a.fresh && access.approved ? (
              <Badge variant="outline" className="text-xs">
                new
              </Badge>
            ) : null}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {access.pending ? (
          <Button size="sm" disabled={!person || act.isPending} onClick={() => act.mutate("approve")}>
            Approve
          </Button>
        ) : null}
        {access.approved ? (
          <Button size="sm" variant="ghost" disabled={!person || act.isPending} onClick={() => act.mutate("revoke")}>
            Take back
          </Button>
        ) : null}
        {!person ? <span className="text-xs text-muted-foreground">Only the person approves.</span> : null}
        {access.approved && !access.pending ? (
          <span className="text-xs text-muted-foreground">
            Approved by {access.approved.by}, {agoText(access.approved.at)}
          </span>
        ) : null}
      </div>
    </Section>
  );
}

const pageHref = (plugin: string, page: string) => `#/plugins/${plugin}/pages/${page}`;

function Card({ p, person }: { p: PluginSummary; person: boolean }) {
  const counts = [
    p.skills.length ? plural(p.skills.length, "skill") : null,
    p.roles.length ? plural(p.roles.length, "role") : null,
    p.pages.length ? plural(p.pages.length, "page") : null,
    p.jobs.length ? plural(p.jobs.length, "job") : null,
  ].filter(Boolean);
  return (
    <div
      className={cn(
        "relative flex flex-col gap-3 rounded-lg border bg-card p-4 transition-colors hover:border-ring/60",
        !p.enabled && "opacity-70",
      )}
    >
      <div className="flex items-start gap-3">
        <PluginIcon p={p} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-base">
              <a href={`#/plugins/${p.name}`} className="after:absolute after:inset-0 after:rounded-lg">
                {p.displayName}
              </a>
            </h2>
            {p.version ? <span className="font-mono text-xs text-muted-foreground">{p.version}</span> : null}
          </div>
          <div className="truncate text-xs text-muted-foreground">
            {p.author ? `by ${p.author.name}` : p.origin === "built-in" ? "comes with Radar" : p.name}
          </div>
        </div>
        <div className="relative z-10">
          <OnOff p={p} person={person} />
        </div>
      </div>
      <p className="line-clamp-2 text-sm text-muted-foreground">{p.tagline || p.description}</p>
      <div className="mt-auto flex flex-wrap items-center gap-1.5">
        <StateBadges p={p} />
        {counts.length ? <span className="ml-auto text-xs text-muted-foreground">{counts.join(" · ")}</span> : null}
      </div>
      {p.enabled && p.next ? (
        <div className="truncate text-xs text-muted-foreground" title={`${p.next.do} (${p.next.why})`}>
          Next: <code>{p.next.do}</code>
        </div>
      ) : null}
      {p.enabled && p.pages.some((x) => !x.problem) ? (
        <div className="relative z-10 flex flex-wrap gap-2">
          {p.pages
            .filter((x) => !x.problem)
            .map((x) => (
              <Button key={x.name} size="sm" variant="outline" asChild>
                <a href={pageHref(p.name, x.name)}>
                  <BookOpenTextIcon /> {x.title}
                </a>
              </Button>
            ))}
        </div>
      ) : null}
    </div>
  );
}

export function Plugins() {
  const v = useApi<PluginsView>("/api/plugins");
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<string | null>(null);
  const all = v.data?.plugins ?? [];
  const cats = useMemo(() => [...new Set(all.map((p) => p.category))].sort(), [all]);
  const shown = all.filter(
    (p) =>
      (!cat || p.category === cat) &&
      (!q || [p.name, p.displayName, p.tagline, p.description, ...p.keywords].some((s) => s.toLowerCase().includes(q.toLowerCase()))),
  );
  const pages = all.filter((p) => p.enabled).flatMap((p) => p.pages.filter((x) => !x.problem).map((x) => ({ p, x })));
  return (
    <>
      <PageHeader
        title="Plugins"
        sub="What plugins add to Radar: skills and roles agents use, pages to open here, and jobs that run on a schedule. Each is built in, added by you, or made by Radar; switch one off to stop using it without removing it."
      />
      {v.isLoading || !v.data ? (
        <Skeleton className="h-64" />
      ) : !all.length ? (
        <Empty icon={<PuzzleIcon />} title="No plugins yet">
          Add one from a terminal: <code>radar plugin add &lt;folder | git URL | github:org/repo&gt;</code>, or ask Radar to make one.
        </Empty>
      ) : (
        <div className="flex flex-col gap-6">
          {pages.length ? (
            <section>
              <h2 className="mb-2 text-sm text-muted-foreground">Pages</h2>
              <div className="flex flex-wrap gap-2">
                {pages.map(({ p, x }) => (
                  <a
                    key={`${p.name}/${x.name}`}
                    href={pageHref(p.name, x.name)}
                    className="flex items-center gap-2 rounded-lg border bg-card py-1.5 pr-3 pl-1.5 text-sm hover:border-ring/60"
                  >
                    <PluginIcon p={p} size={24} />
                    {x.title}
                    <span className="text-xs text-muted-foreground">{agoText(x.builtAt)}</span>
                  </a>
                ))}
              </div>
            </section>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search plugins" className="h-8 w-56" />
            {cats.length > 1
              ? [null, ...cats].map((c) => (
                  <button
                    key={c ?? "all"}
                    type="button"
                    aria-pressed={cat === c}
                    onClick={() => setCat(c)}
                    className={cn(
                      "h-8 rounded-full border px-3 text-sm transition-colors",
                      cat === c ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground hover:border-ring/60",
                    )}
                  >
                    {c ? (CATEGORY_LABEL[c] ?? c) : "All"}
                  </button>
                ))
              : null}
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {shown.map((p) => (
              <Card key={p.name} p={p} person={v.data.person} />
            ))}
          </div>
          {v.data.duplicates.map((d) => (
            <p key={d.root} className="text-sm text-destructive">
              Passed over: {d.root} is also called {d.name}. Rename one of them.
            </p>
          ))}
        </div>
      )}
    </>
  );
}

function Section({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-lg border bg-card p-5", className)}>
      <h2 className="mb-3 text-base">{title}</h2>
      {children}
    </section>
  );
}

function Actions({ actions }: { actions: PluginAction[] }) {
  return (
    <ol className="flex flex-col gap-2">
      {actions.map((a) => (
        <li key={a.do} className="text-sm">
          <Badge variant={a.who === "you" ? "warning" : "outline"}>{a.who}</Badge> <code className="break-all">{a.do}</code>
          <div className="mt-0.5 text-xs text-muted-foreground">{a.why}</div>
        </li>
      ))}
    </ol>
  );
}

function Setting({ plugin, s }: { plugin: string; s: PluginDetail["settings"][number] }) {
  const [v, setV] = useState(s.sensitive ? "" : (s.value ?? ""));
  const save = useAction(
    (value: string | null) => api(`/api/plugins/${plugin}/settings`, { method: "PATCH", body: { [s.key]: value } }),
    (_r, value) => (value === null ? `${s.title} cleared` : `${s.title} saved`),
  );
  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(v === "" ? null : v);
        if (s.sensitive) setV("");
      }}
    >
      <span className="text-sm">
        {s.title}
        {s.required ? <span className="text-destructive"> *</span> : null}{" "}
        {s.set ? <Badge variant="signal">set</Badge> : <Badge variant={s.required ? "warning" : "outline"}>not set</Badge>}
      </span>
      <div className="flex gap-2">
        <Input
          type={s.sensitive ? "password" : s.type === "number" ? "number" : "text"}
          value={v}
          placeholder={s.sensitive && s.set ? "kept in Radar's vault; type to replace" : ""}
          onChange={(e) => setV(e.target.value)}
          className="h-8 max-w-md"
          autoComplete="off"
        />
        <Button size="sm" type="submit" variant="outline" disabled={save.isPending || (s.sensitive && !v)}>
          Save
        </Button>
      </div>
      {s.description ? <span className="text-xs text-muted-foreground">{s.description}</span> : null}
    </form>
  );
}

function PageList({ plugin, pages, person }: { plugin: string; pages: PluginPage[]; person: boolean }) {
  return (
    <ul className="flex flex-col gap-2">
      {pages.map((x) => (
        <li key={x.name} className="flex flex-wrap items-center gap-2 text-sm">
          {x.problem ? (
            <span className="font-medium">{x.title}</span>
          ) : (
            <a className="font-medium text-primary hover:underline" href={pageHref(plugin, x.name)}>
              {x.title}
            </a>
          )}
          {x.description ? <span className="text-muted-foreground">{x.description}</span> : null}
          <span className="ml-auto text-xs text-muted-foreground">
            {x.refreshing ? "building…" : (x.problem ?? `built ${agoText(x.builtAt)}`)}
          </span>
          {x.refresh && person ? <RefreshPage plugin={plugin} page={x} /> : null}
        </li>
      ))}
    </ul>
  );
}

/** Builds a page again (its refresh command, run in the background), and watches until it's done. */
function RefreshPage({ plugin, page }: { plugin: string; page: PluginPage }) {
  const qc = useQueryClient();
  const go = useAction(() => api(`/api/plugins/${plugin}/pages/${page.name}/refresh`, { method: "POST" }), `Building ${page.title}…`);
  useEffect(() => {
    if (!page.refreshing) return;
    const t = setInterval(() => qc.invalidateQueries({ queryKey: [`/api/plugins/${plugin}`] }), 3000);
    return () => clearInterval(t);
  }, [page.refreshing, plugin, qc]);
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={go.isPending || page.refreshing}
      onClick={() => go.mutate()}
      title={`radar plugin refresh ${plugin} ${page.name}`}
    >
      <RefreshCwIcon className={cn(page.refreshing && "animate-spin")} /> {page.refreshing ? "Building" : "Refresh"}
    </Button>
  );
}

const RUN_MARK: Record<PluginRun["status"], string> = { running: "…", ok: "✓", failed: "✗", lost: "?" };

/** Commands Radar ran for the plugin in the background, newest first; a failed one opens to the end of its log. */
function RunList({ runs }: { runs: PluginRun[] }) {
  return (
    <ul className="flex flex-col gap-1.5 text-sm">
      {runs.map((r) => (
        <li key={r.id}>
          <details>
            <summary className="flex cursor-pointer flex-wrap items-center gap-2">
              <span
                className={cn(
                  "w-3 text-center",
                  r.status === "failed" || r.status === "lost" ? "text-destructive" : "text-muted-foreground",
                )}
              >
                {RUN_MARK[r.status]}
              </span>
              <code>{r.job ?? r.words.join(" ")}</code>
              <span className="text-xs text-muted-foreground">
                {r.status === "running" ? "running" : r.status}
                {r.exit_code ? ` (exit ${r.exit_code})` : ""} · {agoText(r.started_at)}
              </span>
            </summary>
            <pre className="mt-1 max-h-64 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap">
              {r.tail || "Nothing written."}
            </pre>
          </details>
        </li>
      ))}
    </ul>
  );
}

export function PluginPageView({ name }: { name: string }) {
  const v = useApi<PluginDetail>(`/api/plugins/${name}`);
  if (v.isLoading || !v.data) return <Skeleton className="h-96" />;
  const p = v.data;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start gap-4">
        <PluginIcon p={p} size={64} />
        <div className="min-w-0 flex-1">
          <div className="mb-1 font-mono text-xs text-muted-foreground">
            <a href="#/plugins" className="hover:underline">
              Plugins
            </a>{" "}
            / {p.name}
          </div>
          <h1 className="text-2xl">
            {p.displayName} {p.version ? <span className="font-mono text-sm text-muted-foreground">{p.version}</span> : null}
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{p.tagline || p.description}</p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <StateBadges p={p} />
            <Badge variant="outline">{CATEGORY_LABEL[p.category] ?? p.category}</Badge>
            {p.license ? <Badge variant="outline">{p.license}</Badge> : null}
            {p.author ? (
              <span className="text-sm text-muted-foreground">
                by{" "}
                {p.author.url ? (
                  <a href={p.author.url} target="_blank" rel="noreferrer" className="hover:underline">
                    {p.author.name}
                  </a>
                ) : (
                  p.author.name
                )}
              </span>
            ) : null}
          </div>
          {p.links.length ? (
            <div className="mt-2 flex flex-wrap gap-3 text-sm">
              {p.links.map((l) => (
                <a
                  key={l.url}
                  href={l.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-primary hover:underline"
                >
                  {l.label} <ExternalLinkIcon className="size-3" />
                </a>
              ))}
            </div>
          ) : null}
        </div>
        <div className="flex items-center gap-2 text-sm">
          {p.enabled ? "On" : "Off"}
          <OnOff p={p} person={p.person} />
        </div>
      </div>

      {!p.enabled ? (
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
          {p.displayName} is off: its skills, roles, MCP servers, commands, pages and jobs aren't used until it's on again.
        </p>
      ) : null}

      {p.access.pending ? <Access plugin={p.name} access={p.access} person={p.person} /> : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-4">
          {p.pages.length ? (
            <Section title="Pages">
              <PageList plugin={p.name} pages={p.pages} person={p.person} />
            </Section>
          ) : null}
          {p.history.length ? (
            <Section title="Recent runs">
              <RunList runs={p.history} />
            </Section>
          ) : null}
          {p.useFor.length || p.examples.length ? (
            <Section title="What it's for">
              {p.useFor.length ? (
                <ul className="list-disc pl-5 text-sm">
                  {p.useFor.map((u) => (
                    <li key={u}>{u}</li>
                  ))}
                </ul>
              ) : null}
              {p.examples.length ? (
                <>
                  <h3 className="mt-3 mb-1 text-sm text-muted-foreground">Try</h3>
                  <ul className="flex flex-col gap-1 text-sm">
                    {p.examples.map((x) => (
                      <li key={x}>
                        <code>{x}</code>
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
            </Section>
          ) : null}
          {p.screenshots.length ? (
            <div className="flex gap-3 overflow-x-auto">
              {p.screenshots.map((s) => (
                <img key={s} src={s} alt="" className="h-48 rounded-lg border" />
              ))}
            </div>
          ) : null}
          <Section title="How to use it">
            {p.readmeHtml ? <Markdown html={p.readmeHtml} /> : <p className="text-sm">{p.description || "It has no README."}</p>}
          </Section>
        </div>

        <div className="flex flex-col gap-4">
          {p.access.asks.length && !p.access.pending ? <Access plugin={p.name} access={p.access} person={p.person} /> : null}
          <Section title={p.check.status === "ready" ? "Ready here" : "To make it ready"}>
            {p.actions.length ? (
              <Actions actions={p.actions} />
            ) : p.problems.some((x) => x.level === "error") ? (
              <p className="text-sm text-destructive">Its manifest has a mistake Radar can't read past: see Problems below.</p>
            ) : (
              <p className="text-sm text-muted-foreground">Everything it needs is here.</p>
            )}
            {p.check.findings.length ? (
              <ul className="mt-3 flex flex-col gap-1 text-xs text-muted-foreground">
                {p.check.findings.map((f) => (
                  <li key={`${f.kind}:${f.what}`}>
                    {f.status === "ready" ? "✓" : f.status === "installable" ? "↓" : "✗"} {f.what}
                  </li>
                ))}
              </ul>
            ) : null}
          </Section>
          {p.settings.length ? (
            <Section title="Settings">
              <div className="flex flex-col gap-4">
                {p.settings.map((s) => (
                  <Setting key={s.key} plugin={p.name} s={s} />
                ))}
              </div>
            </Section>
          ) : null}
          <Section title="What it adds">
            <dl className="flex flex-col gap-2 text-sm">
              {p.skills.length ? (
                <div>
                  <dt className="text-muted-foreground">Skills</dt>
                  {p.skills.map((s) => (
                    <dd key={s.name} title={s.description}>
                      <code>{s.name}</code>
                    </dd>
                  ))}
                </div>
              ) : null}
              {p.roles.length ? (
                <div>
                  <dt className="text-muted-foreground">Roles</dt>
                  {p.roles.map((r) => (
                    <dd key={r}>
                      <a href={`#/roles/${encodeURIComponent(r)}`} className="text-primary hover:underline">
                        {r}
                      </a>
                    </dd>
                  ))}
                </div>
              ) : null}
              {p.jobs.length ? (
                <div>
                  <dt className="text-muted-foreground">Jobs</dt>
                  {p.jobs.map((j) => (
                    <dd key={j.name}>
                      <code>{j.name}</code> {j.every ? <span className="text-muted-foreground">· {j.every}</span> : null}
                      <div className="text-xs text-muted-foreground">
                        {j.run ? `runs ${j.run.join(" ")}, no agent` : `a task for ${j.skill}`}
                      </div>
                      {j.problem ? <div className="text-xs text-destructive">{j.problem}</div> : null}
                    </dd>
                  ))}
                </div>
              ) : null}
              {p.servers.length ? (
                <div>
                  <dt className="text-muted-foreground">MCP servers</dt>
                  <dd>{p.servers.join(", ")}</dd>
                </div>
              ) : null}
              {p.commands.length ? (
                <div>
                  <dt className="text-muted-foreground">Commands</dt>
                  <dd>
                    <code>{p.commands.join(", ")}</code>
                  </dd>
                </div>
              ) : null}
              {p.usedBy.length ? (
                <div>
                  <dt className="text-muted-foreground">Used by</dt>
                  <dd>{p.usedBy.join(", ")}</dd>
                </div>
              ) : null}
            </dl>
          </Section>
          <Section title="Trust">
            <div className="flex flex-col gap-2 text-sm">
              {p.privacy ? <p>{p.privacy}</p> : null}
              {p.runs.length ? (
                <>
                  <div className="text-muted-foreground">What it runs</div>
                  <ul className="flex flex-col gap-1 text-xs">
                    {p.runs.map((r) => (
                      <li key={r}>
                        <code className="break-all">{r}</code>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="text-muted-foreground">It runs no code of its own: only instructions for agents.</p>
              )}
              {p.source ? (
                <p className="text-xs text-muted-foreground">
                  From <code className="break-all">{p.source.source}</code>
                  {p.source.sha ? (
                    <>
                      {" "}
                      at <code>{p.source.sha.slice(0, 12)}</code>
                    </>
                  ) : null}
                  , {agoText(p.source.updatedAt)}
                </p>
              ) : null}
              <p className="text-xs text-muted-foreground">
                Folder <code className="break-all">{p.root}</code>; its data <code className="break-all">{p.data}</code>
              </p>
            </div>
          </Section>
          {p.problems.length ? (
            <Section title="Problems">
              <ul className="flex flex-col gap-1 text-sm">
                {p.problems.map((x) => (
                  <li key={x.says} className={x.level === "error" ? "text-destructive" : "text-warning"}>
                    {x.says}
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** One of a plugin's pages, in a frame that runs its scripts in an origin of its own: it can't reach Radar's API. */
export function PluginFrame({ name, page }: { name: string; page: string }) {
  const v = useApi<PluginDetail>(`/api/plugins/${name}`);
  if (v.isLoading || !v.data) return <Skeleton className="h-[80vh]" />;
  const p = v.data;
  const x = p.pages.find((y) => y.name === page);
  if (!x || !p.enabled)
    return <Empty title="No such page">{p.enabled ? `${p.displayName} has no page ${page}.` : `${p.displayName} is off.`}</Empty>;
  if (x.problem) return <Empty title={x.title}>{x.problem}</Empty>;
  return (
    <div className="-mx-2 flex h-[calc(100dvh-5rem)] flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 px-2 text-sm">
        <PluginIcon p={p} size={24} />
        <a href={`#/plugins/${p.name}`} className="text-muted-foreground hover:underline">
          {p.displayName}
        </a>
        <span className="text-muted-foreground">/</span>
        <span className="font-medium">{x.title}</span>
        <span className="text-xs text-muted-foreground">{x.refreshing ? "building…" : `built ${agoText(x.builtAt)}`}</span>
        <span className="ml-auto" />
        {x.refresh && p.person ? <RefreshPage plugin={p.name} page={x} /> : null}
        <a href={x.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
          Open in a tab <ExternalLinkIcon className="size-3" />
        </a>
      </div>
      <iframe
        key={x.builtAt}
        title={x.title}
        src={x.url}
        sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-downloads allow-forms allow-modals"
        className="min-h-0 w-full flex-1 rounded-lg border bg-white"
      />
    </div>
  );
}
