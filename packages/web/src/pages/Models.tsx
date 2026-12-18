import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EyeOffIcon,
  FlaskConicalIcon,
  KeyRoundIcon,
  Loader2Icon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  ServerIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SparklesIcon,
  TerminalIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { Confirm } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input, Label, NativeSelect } from "@/components/ui/input";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { Switch } from "@/components/ui/switch";
import { Tip } from "@/components/ui/tooltip";
import {
  api,
  type Budget,
  type CatalogOp,
  type ConnectionNode,
  type DataUse,
  type HarnessNode,
  type ModelNode,
  type ModelsView,
  R,
  type RouteState,
  type Scorecard,
  type Supports,
  type TestResult,
  useAction,
  useApi,
} from "@/lib/api";
import { cn, when } from "@/lib/utils";

// ---------------------------------------------------------------------------------------------------- formatting

/** Harness labels, from the registry (each harness node carries its own); the known ones until the view loads. */
const HARNESS: Record<string, string> = { claude: "Claude Code", pi: "pi", codex: "Codex" };
const label = (name: string) => HARNESS[name] ?? name;
/** What a harness supports, as a person reads it. */
const CAPS: [keyof Supports, string, string][] = [
  ["steer", "tell", "Messages reach a running worker between steps"],
  ["effort", "effort", "Takes an effort level"],
  ["cost", "cost", "Reports what each run cost (otherwise tokens, priced from the catalog)"],
  ["resume", "resume", "The lead can pick its conversation back up"],
  ["rateLimits", "limits", "Reports how close a connection is to its limits"],
];
const AUTH: Record<ConnectionNode["auth"], string> = {
  subscription: "subscription",
  "api-key": "API key",
  oauth: "account login",
  server: "your server",
  default: "default",
};
/** How a configuration reads to a person: "Claude Opus · high", with where it runs beside it. */
function describe(route: string): { name: string; where: string; effort: string | null } {
  const [base = route, effort = null] = route.split("@") as [string, string | undefined];
  const parts = base.split("/");
  if (parts.length < 3) return { name: `${label(base)}'s default`, where: label(base), effort };
  const [harness = "", conn, ...model] = parts;
  const m = model.join("/").replace(/^~/, "");
  const name = harness === "claude" ? `Claude ${m.charAt(0).toUpperCase()}${m.slice(1)}` : (m.split("/").at(-1) ?? m);
  return {
    name,
    where: harness === "claude" ? (conn === "api" ? "Anthropic API" : "Claude subscription") : `${label(harness)} · ${conn}`,
    effort,
  };
}
const price = (cost: { input: number; output: number } | null | undefined, custom?: boolean, route?: string) => {
  if (custom) return "free";
  if (!cost) return route?.split("/")[1] === "subscription" ? "subscription" : null;
  const f = (n: number) => (n < 0.1 ? n.toFixed(3) : n < 10 ? n.toFixed(2) : n.toFixed(0));
  return `$${f(cost.input)} / $${f(cost.output)}`;
};
const ctx = (n: number | null) => (n == null ? null : n >= 1_000_000 ? `${n / 1_000_000}M` : `${Math.round(n / 1000)}K`);
const usd = (n: number) => `$${n < 10 ? n.toFixed(2) : n.toFixed(0)}`;
const record = (s: Scorecard | null) =>
  !s?.runs
    ? null
    : `${s.runs} runs · ~${usd(s.avgUsd)} · ${s.avgSec}s${s.reviewed ? ` · ${Math.round((100 * s.passedFirst) / s.reviewed)}% passed review first time` : ""}`;
const STATE: Record<RouteState["state"], { dot: string; label: string }> = {
  ok: { dot: "bg-primary", label: "Ready" },
  off: { dot: "bg-muted-foreground", label: "Switched off" },
  held: { dot: "bg-warning", label: "Held" },
  capped: { dot: "bg-warning", label: "Over its cap" },
  missing: { dot: "bg-destructive", label: "Not available" },
  "not-installed": { dot: "bg-destructive", label: "Not installed" },
};

/** Changes to the catalog: switches, picks, caps, notes, added models. */
function useCatalog() {
  return useAction(
    (ops: CatalogOp[]) => api(`/api/models/catalog`, { method: "POST", body: { ops } }),
    () => null,
  );
}

// ---------------------------------------------------------------------------------------------------- the page

type Cfg = { routes: Record<string, string[]>; harness: string };

export function Models() {
  const [refresh, setRefresh] = useState(0);
  const v = useApi<ModelsView>(`/api/models${refresh ? `?refresh=1&n=${refresh}` : ""}`);
  // Every harness names itself: a new adapter reads right everywhere a configuration is described.
  for (const h of v.data?.tree ?? []) HARNESS[h.name] = h.label;
  const cfg = useApi<Cfg>(R("config", "config"));
  const routes = cfg.data?.routes ?? {};
  const save = useAction(
    (next: Record<string, string[]>) => api(R("config", "config"), { method: "PATCH", body: { routes: next } }),
    "Saved",
  );
  const resume = useAction(() => api(`/api/models/resume`, { method: "POST" }));
  const [picking, setPicking] = useState<string | null>(null);
  const [tab, setTab] = useState<"use" | "who">("use");

  const setRole = (role: string, list: string[] | null) => {
    const next = { ...routes };
    if (list?.length) next[role] = list;
    else delete next[role];
    save.mutate(next);
  };
  const listOf = (role: string): string[] => routes[role] ?? (role === "*" ? [] : (routes["*"] ?? []));

  return (
    <>
      <PageHeader
        title="Models"
        sub="Four layers decide what a worker runs on: the harness (the AI coding tool: Claude Code, Codex, pi or Grok Build), the connection it reaches models through (a subscription, an API key, a server you run), the model, and its effort. Switch on what Radar may use; then choose what each kind of work runs on, with fallbacks."
      >
        <Button size="sm" variant="outline" onClick={() => setRefresh((n) => n + 1)} disabled={v.isFetching}>
          <RefreshCwIcon className={cn(v.isFetching && "animate-spin")} /> {v.isFetching ? "Checking…" : "Check again"}
        </Button>
      </PageHeader>

      {v.isLoading || !v.data || !cfg.data ? (
        <Skeleton className="h-96" />
      ) : (
        <div className="flex flex-col gap-6">
          <Notices
            v={v.data}
            cfg={cfg.data}
            onStart={(next) => save.mutate(next)}
            onResume={() => resume.mutate()}
            busy={save.isPending || resume.isPending}
          />

          <div className="flex w-fit gap-0.5 rounded-lg border bg-card p-0.5">
            {(
              [
                ["use", "What Radar may use"],
                ["who", "Who runs what"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                className={cn(
                  "rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground",
                  k === tab && "bg-background text-heading shadow-xs",
                )}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === "use" ? (
            <section className="flex flex-col gap-4">
              <PrivacyCard v={v.data} />
              {v.data.tree.map((h) => (
                <HarnessCard key={h.name} h={h} onChanged={() => setRefresh((n) => n + 1)} />
              ))}
            </section>
          ) : (
            <section className="flex flex-col gap-4">
              <p className="max-w-3xl text-sm text-muted-foreground">
                Each role tries its configurations in order. When one's connection hits a usage limit or a cap, or a layer is switched off,
                the next one takes the work. Roles you don't set use the default. A ticket can name its own configuration too.
              </p>
              <div className="rounded-lg border bg-card">
                <RoleRow
                  title="Default"
                  description="Every role without its own list below."
                  states={v.data.defaults}
                  list={routes["*"] ?? []}
                  own
                  legacy={v.data.legacy.active}
                  onChange={(l) => setRole("*", l)}
                  onAdd={() => setPicking("*")}
                />
              </div>
              {v.data.groups.map((g) => (
                <div key={g.name} className="rounded-lg border bg-card">
                  <div className="border-b px-4 py-3">
                    <h3 className="font-heading text-heading">{g.name}</h3>
                    <p className="text-sm text-muted-foreground">{g.about}</p>
                  </div>
                  <div className="divide-y">
                    {g.roles.map((r) => (
                      <RoleRow
                        key={r.name}
                        title={r.name}
                        description={r.description}
                        tier={r.tier}
                        states={r.routes}
                        list={r.own ? (routes[r.name] ?? []) : listOf(r.name)}
                        own={r.own}
                        legacy={v.data.legacy.active}
                        onChange={(l) => setRole(r.name, l)}
                        onCustomize={() => setRole(r.name, listOf(r.name).length ? listOf(r.name) : r.routes.map((x) => x.route))}
                        onAdd={() => setPicking(r.name)}
                      />
                    ))}
                  </div>
                </div>
              ))}
              {v.data.usage.length ? <Usage v={v.data} /> : null}
            </section>
          )}
          <p className="text-xs text-muted-foreground">
            Checked what this machine offers {when(v.data.discovery.at)}. The terminal has all of this:{" "}
            <code className="font-mono">radar models</code>.
          </p>
        </div>
      )}

      <ConfigPicker
        open={picking !== null}
        tree={v.data?.tree ?? []}
        exclude={picking ? listOf(picking) : []}
        title={picking === "*" ? "Add to the default" : picking ? `Add for ${picking}` : ""}
        onClose={() => setPicking(null)}
        onPick={(route) => {
          if (!picking) return;
          const cur = picking === "*" ? (routes["*"] ?? []) : (routes[picking] ?? listOf(picking));
          setRole(picking, [...cur, route]);
          setPicking(null);
        }}
      />
    </>
  );
}

/** One role's models, as "Who runs what" shows them (the same row, picker and saving): for the Roles page. */
export function RoleModels({ role }: { role: string }) {
  const v = useApi<ModelsView>("/api/models");
  for (const h of v.data?.tree ?? []) HARNESS[h.name] = h.label;
  const cfg = useApi<Cfg>(R("config", "config"));
  const save = useAction(
    (next: Record<string, string[]>) => api(R("config", "config"), { method: "PATCH", body: { routes: next } }),
    "Saved",
  );
  const [picking, setPicking] = useState(false);
  if (!v.data || !cfg.data) return <Skeleton className="h-16" />;
  const routes = cfg.data.routes ?? {};
  const r = v.data.groups.flatMap((g) => g.roles).find((x) => x.name === role);
  if (!r)
    return (
      <p className="px-4 py-3 text-sm text-muted-foreground">
        Radar hasn't seen this role yet:{" "}
        <a className="underline" href="#/models">
          the Models page
        </a>{" "}
        has every role's models.
      </p>
    );
  const listOf = (name: string): string[] => routes[name] ?? routes["*"] ?? [];
  const set = (list: string[] | null) => {
    const next = { ...routes };
    if (list?.length) next[role] = list;
    else delete next[role];
    save.mutate(next);
  };
  return (
    <>
      <RoleRow
        title={role}
        description="Its models, tried in order: when one can't take the work (a usage limit, a cap, switched off), the next does."
        tier={r.tier}
        states={r.routes}
        list={r.own ? (routes[role] ?? []) : listOf(role)}
        own={r.own}
        legacy={v.data.legacy.active}
        onChange={set}
        onCustomize={() => set(listOf(role).length ? listOf(role) : r.routes.map((x) => x.route))}
        onAdd={() => setPicking(true)}
      />
      <ConfigPicker
        open={picking}
        tree={v.data.tree}
        exclude={listOf(role)}
        title={`Add for ${role}`}
        onClose={() => setPicking(false)}
        onPick={(route) => {
          set([...(routes[role] ?? listOf(role)), route]);
          setPicking(false);
        }}
      />
    </>
  );
}

// ---------------------------------------------------------------------------------------------------- notices

function Notices({
  v,
  cfg,
  onStart,
  onResume,
  busy,
}: {
  v: ModelsView;
  cfg: Cfg;
  onStart: (r: Record<string, string[]>) => void;
  onResume: () => void;
  busy: boolean;
}) {
  const claude = v.tree.find((h) => h.name === "claude");
  const sub = claude?.connections.find((c) => c.id === "subscription");
  const now = describe(v.legacy.frontier);
  return (
    <>
      {v.legacy.active ? (
        <div className="rounded-lg border border-primary/40 bg-primary/5 p-4">
          <div className="flex items-start gap-3">
            <SparklesIcon className="mt-0.5 size-5 shrink-0 text-primary" />
            <div className="min-w-0 flex-1">
              <h3 className="font-heading text-heading">Nothing chosen yet</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                Every role runs on <strong className="text-foreground">{now.name}</strong>
                {cfg.harness === "auto" ? <>, because the harness setting is “auto”, which picks pi whenever it's installed</> : null}.
                Start from one of these, then adjust any role under “Who runs what”.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {sub?.ready ? (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      onStart({
                        "*": ["claude/subscription/opus"],
                        verifier: ["claude/subscription/haiku"],
                        consolidator: ["claude/subscription/haiku"],
                        "voice-analyst": ["claude/subscription/haiku"],
                      })
                    }
                  >
                    Use my Claude subscription for everything
                  </Button>
                ) : null}
                <Button size="sm" variant="outline" disabled={busy} onClick={() => onStart({ "*": [v.legacy.frontier] })}>
                  Keep what runs now
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
      {v.holds.map((h) => (
        <div
          key={`${h.account}/${h.model ?? ""}`}
          className="flex flex-wrap items-center gap-3 rounded-lg border border-warning/50 bg-warning/5 p-4"
        >
          <AlertTriangleIcon className="size-5 shrink-0 text-warning" />
          <div className="min-w-0 flex-1 text-sm">
            <strong className="text-heading">{h.model ? `${h.account}/${h.model}` : h.account}</strong> is held until {when(h.until)}
            {h.kind === "limit"
              ? h.model
                ? " (the model's own usage limit: the connection's other models still run)"
                : " (a usage limit)"
              : h.kind === "login"
                ? " (not logged in)"
                : h.kind === "budget"
                  ? " (over a spending cap)"
                  : " (agents dying at start)"}
            . Work on it falls through to each role's next configuration.
            <div className="mt-0.5 truncate text-xs text-muted-foreground">{h.why}</div>
          </div>
          {h.kind !== "budget" ? (
            <Button size="sm" variant="outline" onClick={onResume} disabled={busy}>
              Resume now
            </Button>
          ) : null}
        </div>
      ))}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------- what Radar may use

function HarnessCard({ h, onChanged }: { h: HarnessNode; onChanged: () => void }) {
  const uid = useId();
  const cat = useCatalog();
  const [keyFor, setKeyFor] = useState<string | null>(null);
  const [addServer, setAddServer] = useState(false);
  const shown = h.connections.filter((c) => c.ready || c.custom || c.enabled === false || c.models.some((m) => m.explicit));
  const setup = h.connections.filter((c) => !shown.includes(c));
  return (
    <div className={cn("rounded-lg border bg-card", !h.enabled && "opacity-70")}>
      <div className="flex flex-wrap items-center gap-3 border-b px-4 py-3">
        {h.name === "claude" ? (
          <BotIcon className="size-5 text-primary" />
        ) : h.name === "pi" ? (
          <SparklesIcon className="size-5 text-primary" />
        ) : (
          <TerminalIcon className="size-5 text-primary" />
        )}
        <div className="min-w-0">
          <h2 className="font-heading text-lg text-heading">{h.label}</h2>
          <p className="text-sm text-muted-foreground">{h.installed ? `${h.version ? `${h.version} · ` : ""}${h.detail}` : h.detail}</p>
        </div>
        {h.supports ? <Capabilities h={h} /> : null}
        {h.installed ? (
          <label htmlFor={`${uid}-on`} className="ml-auto flex items-center gap-2 text-sm text-muted-foreground">
            <Switch
              id={`${uid}-on`}
              checked={h.enabled}
              onCheckedChange={(on) => cat.mutate([{ op: "switch", target: h.name, on: on ? null : false }])}
              aria-label={`Use ${h.label}`}
            />
            {h.enabled ? "On" : "Off"}
          </label>
        ) : null}
      </div>
      {h.installed && h.warning ? (
        <div className="flex items-start gap-2 border-b bg-warning/5 px-4 py-2.5 text-sm">
          <ShieldAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" />
          <span>{h.warning}</span>
        </div>
      ) : null}
      {h.installed ? (
        <div className="divide-y">
          {shown.map((c) => (
            <ConnectionRow key={c.key} c={c} harnessOn={h.enabled} onKey={() => setKeyFor(c.id)} onChanged={onChanged} />
          ))}
          {h.name === "pi" ? (
            <div className="flex flex-wrap items-center gap-2 px-4 py-3">
              <Button size="xs" variant="outline" onClick={() => setKeyFor("")}>
                <KeyRoundIcon /> Connect a provider with an API key
              </Button>
              <Button size="xs" variant="outline" onClick={() => setAddServer(true)}>
                <ServerIcon /> Add a server you run
              </Button>
              {setup.length ? (
                <span className="text-xs text-muted-foreground">Also available: {setup.map((c) => c.name).join(", ")}</span>
              ) : null}
            </div>
          ) : h.connections.some((c) => !c.ready) ? (
            <p className="px-4 py-3 text-xs text-muted-foreground">
              {h.connections
                .filter((c) => !c.ready)
                .map((c) => `${c.name}: ${c.why}`)
                .join(" · ")}
            </p>
          ) : null}
        </div>
      ) : null}
      {h.name === "pi" ? (
        <>
          <KeyDialog
            provider={keyFor}
            providers={h.connections.filter((c) => !c.custom && c.auth !== "oauth")}
            onClose={() => setKeyFor(null)}
            onSaved={onChanged}
          />
          <ServerDialog open={addServer} taken={h.connections.map((x) => x.id)} onClose={() => setAddServer(false)} onSaved={onChanged} />
        </>
      ) : null}
    </div>
  );
}

const TRAINS: Record<DataUse["trains"], { text: string; variant: "secondary" | "warning" | "outline" | "destructive"; about: string }> = {
  no: { text: "not trained on", variant: "secondary", about: "Not trained on" },
  setting: { text: "your setting", variant: "outline", about: "Your account's setting decides" },
  may: { text: "may train", variant: "destructive", about: "May train on what it's sent" },
  unknown: { text: "terms unknown", variant: "warning", about: "Radar doesn't know its terms" },
};

/** Whether a model's provider may train on what Radar sends it: your code, tickets and conversations. */
function TrainsBadge({ d }: { d: DataUse }) {
  const t = TRAINS[d.trains];
  return (
    <Tip
      label={
        <span>
          {t.about}: {d.why}
        </span>
      }
    >
      <Badge variant={t.variant} className="gap-1">
        {d.trains === "no" ? <ShieldCheckIcon className="size-3" /> : <EyeOffIcon className="size-3" />}
        {t.text}
      </Badge>
    </Tip>
  );
}

/** The person's switch: never send code to a model whose provider may train on it. */
function PrivacyCard({ v }: { v: ModelsView }) {
  const cat = useCatalog();
  const all = v.tree.flatMap((h) =>
    h.installed && h.enabled ? h.connections.filter((c) => c.enabled && c.ready).flatMap((c) => c.models.filter((m) => m.enabled)) : [],
  );
  const risky = all.filter((m) => m.data.trains !== "no").length;
  return (
    <div
      className={cn(
        "flex flex-wrap items-start gap-3 rounded-lg border p-4",
        v.privacy.noTraining ? "border-primary/40 bg-primary/5" : "bg-card",
      )}
    >
      {v.privacy.noTraining ? (
        <ShieldCheckIcon className="mt-0.5 size-5 shrink-0 text-primary" />
      ) : (
        <ShieldAlertIcon className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
      )}
      <div className="min-w-0 flex-1">
        <h3 className="font-heading text-heading">Never use models that may train on my code</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          {v.privacy.noTraining ? (
            <>
              On: only your own servers, API terms that don't train, connections you've checked, and OpenRouter providers that don't train
              {v.privacy.openRouterRouting ? " (pi asks OpenRouter for those on every request)" : ""}.{" "}
              {risky ? `${risky} switched-on model${risky === 1 ? "" : "s"} won't run until checked.` : "Everything switched on qualifies."}
            </>
          ) : (
            <>
              Each model shows whether its provider may train on what Radar sends it.{" "}
              {risky
                ? `${risky} of ${all.length} switched-on model${all.length === 1 ? "" : "s"} aren't known to be safe.`
                : "Everything switched on is safe."}{" "}
              Turn this on and those never run.
            </>
          )}
        </p>
      </div>
      <Switch
        checked={v.privacy.noTraining}
        onCheckedChange={(on) => cat.mutate([{ op: "privacy", noTraining: on }])}
        aria-label="Never use models that may train on my code"
      />
    </div>
  );
}

/** A connection whose training depends on your account's setting or terms Radar doesn't know: where to check, and a
 *  box to say you have. */
function DataLine({ c }: { c: ConnectionNode }) {
  const uid = useId();
  const cat = useCatalog();
  if (c.data.trains === "no" || c.data.trains === "may") return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <EyeOffIcon className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1">
        {c.data.why}
        {c.data.check ? (
          <>
            {" "}
            ·{" "}
            <a className="underline hover:text-foreground" href={c.data.check} target="_blank" rel="noreferrer">
              check it
            </a>
          </>
        ) : null}
      </span>
      <label htmlFor={`${uid}-checked`} className="flex items-center gap-1.5">
        <Switch
          id={`${uid}-checked`}
          checked={c.checked}
          onCheckedChange={(on) => cat.mutate([{ op: "checked", connection: c.key, on }])}
          aria-label="I've checked: it doesn't train"
        />
        I've checked: it doesn't train
      </label>
    </div>
  );
}

/** The harness's guardrail (can Radar stop a tool call?) and what else it supports, with its caveats on hover. */
function Capabilities({ h }: { h: HarnessNode }) {
  const s = h.supports as Supports;
  const hard = s.veto === "hard";
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Tip
        label={
          hard ? "Radar's guardrails stop any tool call before it runs" : `Its veto is ${s.veto}: Radar's guardrails can only advise it`
        }
      >
        <Badge variant={hard ? "secondary" : "warning"} className="gap-1">
          {hard ? <ShieldCheckIcon className="size-3" /> : <ShieldAlertIcon className="size-3" />}
          {hard ? "guarded" : "advisory"}
        </Badge>
      </Tip>
      {CAPS.filter(([k]) => s[k]).map(([k, text, about]) => (
        <Tip key={k} label={about}>
          <Badge variant="outline">{text}</Badge>
        </Tip>
      ))}
      {h.notes.length ? (
        <Tip
          label={
            <span>
              {h.notes.map((n) => (
                <span key={n} className="block">
                  {n}
                </span>
              ))}
            </span>
          }
        >
          <Badge variant="outline">notes</Badge>
        </Tip>
      ) : null}
    </div>
  );
}

function ConnectionRow({
  c,
  harnessOn,
  onKey,
  onChanged,
}: {
  c: ConnectionNode;
  harnessOn: boolean;
  onKey: () => void;
  onChanged: () => void;
}) {
  const cat = useCatalog();
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const removeServer = useAction(() => api(`/api/models/servers/${encodeURIComponent(c.id)}`, { method: "DELETE" }));
  const removeKey = useAction(() => api(`/api/models/key/${encodeURIComponent(c.id)}`, { method: "DELETE" }));
  const on = c.models.filter((m) => m.enabled).length;
  const live = harnessOn && c.enabled && c.ready;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
        <button type="button" onClick={() => setOpen((o) => !o)} className="flex min-w-0 items-center gap-2 text-left" aria-expanded={open}>
          {open ? <ChevronDownIcon className="size-4 shrink-0" /> : <ChevronRightIcon className="size-4 shrink-0" />}
          <span
            className={cn(
              "size-2 shrink-0 rounded-full",
              !c.ready ? "bg-destructive" : c.held ? "bg-warning" : live ? "bg-primary" : "bg-muted-foreground",
            )}
          />
          <span className="font-medium text-heading">{c.name}</span>
          <Badge>{AUTH[c.auth]}</Badge>
          <span className="font-mono text-xs text-muted-foreground">{c.key}</span>
        </button>
        <span className="text-sm text-muted-foreground">
          {!c.ready ? c.why : `${on} of ${c.listed} model${c.listed === 1 ? "" : "s"} on${c.mode === "pick" ? ", picked" : ""}`}
        </span>
        {c.held ? <Badge variant="warning">held until {when(c.held.until)}</Badge> : null}
        {c.checked ? (
          <Badge variant="secondary" className="gap-1">
            <ShieldCheckIcon className="size-3" />
            checked
          </Badge>
        ) : c.data.trains !== "no" && c.data.trains !== "may" ? (
          <TrainsBadge d={c.data} />
        ) : null}
        {c.budgets
          .filter((b) => b.over)
          .map((b) => (
            <Badge key={b.window} variant="warning">
              over its {b.window} cap
            </Badge>
          ))}
        <span className="ml-auto text-xs text-muted-foreground">
          {c.auth === "subscription" ? "" : `${usd(c.spentToday)} today · ${usd(c.spentMonth)} this month`}
        </span>
        <Switch
          checked={c.enabled}
          onCheckedChange={(v) => cat.mutate([{ op: "switch", target: c.key, on: v ? null : false }])}
          aria-label={`Use ${c.name}`}
        />
      </div>
      {open ? (
        <div className="flex flex-col gap-4 border-t bg-muted/20 px-4 py-4 md:pl-10">
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Label>Which models it may use</Label>
              <div className="flex w-fit gap-0.5 rounded-lg border bg-card p-0.5 text-sm">
                {(
                  [
                    ["all", "Every model it offers"],
                    ["pick", "Only the ones I pick"],
                  ] as const
                ).map(([m, label]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => cat.mutate([{ op: "mode", connection: c.key, mode: m }])}
                    className={cn(
                      "rounded-md px-2.5 py-1 text-muted-foreground hover:text-foreground",
                      m === c.mode && "bg-background text-heading shadow-xs",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="text-xs text-muted-foreground">
                {c.mode === "pick"
                  ? "New models it starts offering stay off until you switch them on."
                  : "Everything it offers is usable, except models you switch off."}
              </span>
            </div>
            <Budgets c={c} />
          </div>
          <DataLine c={c} />
          <NotesField
            value={c.notes}
            placeholder="Notes for you and the lead: what this account is for, its limits…"
            onSave={(notes) => cat.mutate([{ op: "note", target: c.key, notes }])}
          />
          <ModelList c={c} />
          <div className="flex flex-wrap gap-2">
            {c.auth === "api-key" && c.harness === "pi" ? (
              <Button size="xs" variant="outline" onClick={onKey}>
                <KeyRoundIcon /> {c.ready ? "Replace key" : "Add key"}
              </Button>
            ) : null}
            {c.harness === "pi" && c.ready && c.auth === "api-key" ? (
              <Button size="xs" variant="ghost" onClick={() => setRemoving(true)}>
                <Trash2Icon /> Remove key
              </Button>
            ) : null}
            {c.custom && !c.machines ? (
              <Button size="xs" variant="ghost" onClick={() => setRemoving(true)}>
                <Trash2Icon /> Remove server
              </Button>
            ) : null}
          </div>
          {c.machines ? (
            <p className="text-xs text-muted-foreground">
              This server runs on {c.machines.join(", ")}, so work on it runs there. Change or remove it on that machine (
              <code>radar models server add|remove</code>).
            </p>
          ) : null}
        </div>
      ) : null}
      <Confirm
        open={removing}
        onOpenChange={setRemoving}
        title={c.custom ? `Remove ${c.name}?` : `Remove ${c.name}'s key?`}
        description="Roles using its models fall through to their next configuration; a role with nothing else waits."
        confirm="Remove"
        destructive
        onConfirm={() => (c.custom ? removeServer : removeKey).mutate(undefined, { onSuccess: onChanged })}
      />
    </div>
  );
}

function ModelList({ c }: { c: ConnectionNode }) {
  const uid = useId();
  const cat = useCatalog();
  const [q, setQ] = useState("");
  const [onlyOn, setOnlyOn] = useState(c.listed > 20);
  const [safeOnly, setSafeOnly] = useState(false);
  const [added, setAdded] = useState("");
  const [limit, setLimit] = useState(40);
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return c.models.filter(
      (m) => (!onlyOn || m.enabled || q) && (!safeOnly || m.data.trains === "no") && words.every((w) => m.model.toLowerCase().includes(w)),
    );
  }, [c.models, q, onlyOn, safeOnly]);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Label className="mr-auto">Models</Label>
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-2 left-2 size-4 text-muted-foreground" />
          <Input
            className="h-8 w-56 pl-7 text-sm"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={`Search ${c.listed} models`}
          />
        </div>
        {c.listed > 20 ? (
          <label htmlFor={`${uid}-only-on`} className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Switch id={`${uid}-only-on`} checked={onlyOn} onCheckedChange={setOnlyOn} aria-label="Only switched on" /> only switched on
          </label>
        ) : null}
        {c.models.some((m) => m.data.trains !== "no") ? (
          <label htmlFor={`${uid}-safe-only`} className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Switch id={`${uid}-safe-only`} checked={safeOnly} onCheckedChange={setSafeOnly} aria-label="Only models not trained on" /> only
            not trained on
          </label>
        ) : null}
      </div>
      <div className="overflow-hidden rounded-md border bg-card">
        {shown.length ? (
          shown.slice(0, limit).map((m) => <ModelRow key={m.route} m={m} connectionOn={c.enabled} />)
        ) : (
          <p className="p-4 text-sm text-muted-foreground">
            {onlyOn && !q ? "None switched on yet. Search for a model, or turn off “only switched on” to browse." : "Nothing matches."}
          </p>
        )}
        {shown.length > limit ? (
          <button
            type="button"
            className="w-full border-t py-2 text-sm text-muted-foreground hover:text-foreground"
            onClick={() => setLimit((n) => n + 60)}
          >
            Show more ({shown.length - limit})
          </button>
        ) : null}
      </div>
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (added.trim()) cat.mutate([{ op: "add", connection: c.key, model: added.trim() }], { onSuccess: () => setAdded("") });
        }}
      >
        <Input
          className="h-8 w-72 text-sm"
          value={added}
          onChange={(e) => setAdded(e.target.value)}
          placeholder={c.harness === "claude" ? "Add a model by id, e.g. claude-fable-5-2" : "Add a model it doesn't list, by id"}
        />
        {added.trim() ? (
          <Button size="xs" type="submit" variant="outline">
            <PlusIcon /> Add
          </Button>
        ) : null}
      </form>
    </div>
  );
}

function ModelRow({ m, connectionOn }: { m: ModelNode; connectionOn: boolean }) {
  const cat = useCatalog();
  const [editing, setEditing] = useState(false);
  const d = describe(m.route);
  const rec = record(m.stats);
  return (
    <div className={cn("border-b px-3 py-2 last:border-0", !m.enabled && "bg-muted/30")}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Switch
          checked={m.enabled}
          disabled={!connectionOn}
          onCheckedChange={(v) => cat.mutate([{ op: "switch", target: m.route, on: v }])}
          aria-label={`Use ${m.model}`}
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className={cn("text-sm", m.enabled ? "text-heading" : "text-muted-foreground")}>{d.name}</span>
            {d.name !== m.model ? <span className="font-mono text-xs text-muted-foreground">{m.model}</span> : null}
            {m.added ? <Badge>added by you</Badge> : null}
            {m.held ? <Badge variant="warning">held until {when(m.held.until)}</Badge> : null}
            <TrainsBadge d={m.data} />
            {m.tags.map((t) => (
              <Badge key={t} variant="secondary">
                {t}
              </Badge>
            ))}
          </div>
          <div className="text-xs text-muted-foreground">
            {[
              price(m.cost, m.custom, m.route),
              ctx(m.context) ? `${ctx(m.context)} context` : null,
              rec ?? (m.enabled ? "no runs here yet" : null),
            ]
              .filter(Boolean)
              .join(" · ")}
            {m.notes ? <span className="italic"> · {m.notes}</span> : null}
          </div>
        </div>
        {m.efforts.length ? (
          <fieldset className="flex min-w-auto flex-wrap items-center gap-1" aria-label="Effort levels">
            <span className="text-xs text-muted-foreground">effort</span>
            {m.efforts.map((e) => (
              <Tip key={e.level} label={e.enabled ? `Switch ${e.level} off for this model` : `Switch ${e.level} back on`}>
                <button
                  type="button"
                  disabled={!m.enabled}
                  onClick={() => cat.mutate([{ op: "switch", target: m.route, on: e.enabled ? false : null, effort: e.level }])}
                  className={cn(
                    "rounded border px-1.5 py-0.5 font-mono text-[0.68rem]",
                    e.enabled ? "border-primary/40 bg-primary/10 text-primary" : "text-muted-foreground line-through",
                  )}
                >
                  {e.level}
                </button>
              </Tip>
            ))}
          </fieldset>
        ) : (
          <span className="text-xs text-muted-foreground">no effort setting</span>
        )}
        <div className="flex items-center">
          {m.enabled ? <TestButton route={m.route} /> : null}
          <Tip label="Notes and tags">
            <Button size="icon-sm" variant="ghost" onClick={() => setEditing((x) => !x)} aria-label="Notes and tags">
              <PlusIcon className={cn(editing && "rotate-45")} />
            </Button>
          </Tip>
        </div>
      </div>
      {editing ? <NoteAndTags m={m} onDone={() => setEditing(false)} /> : null}
    </div>
  );
}

function NoteAndTags({ m, onDone }: { m: ModelNode; onDone: () => void }) {
  const uid = useId();
  const cat = useCatalog();
  const [notes, setNotes] = useState(m.notes);
  const [tags, setTags] = useState(m.tags.join(", "));
  return (
    <form
      className="mt-2 flex flex-wrap items-end gap-2 pl-12"
      onSubmit={(e) => {
        e.preventDefault();
        cat.mutate(
          [
            {
              op: "note",
              target: m.route,
              notes,
              tags: tags
                .split(",")
                .map((t) => t.trim())
                .filter(Boolean),
            },
          ],
          { onSuccess: onDone },
        );
      }}
    >
      <label htmlFor={`${uid}-note`} className="flex min-w-60 flex-1 flex-col gap-1">
        <span className="text-xs text-muted-foreground">Your note (the lead reads it when choosing)</span>
        <Input
          id={`${uid}-note`}
          className="h-8 text-sm"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="best for UI work; slow on big diffs…"
        />
      </label>
      <label htmlFor={`${uid}-tags`} className="flex w-56 flex-col gap-1">
        <span className="text-xs text-muted-foreground">Tags</span>
        <Input
          id={`${uid}-tags`}
          className="h-8 text-sm"
          value={tags}
          onChange={(e) => setTags(e.target.value)}
          placeholder="fast, careful, cheap"
        />
      </label>
      <Button size="sm" type="submit">
        Save
      </Button>
    </form>
  );
}

function Budgets({ c }: { c: ConnectionNode }) {
  const cat = useCatalog();
  const [rows, setRows] = useState<Budget[]>(c.budgets.map(({ window, usd, action }) => ({ window, usd, action })));
  const dirty = JSON.stringify(rows) !== JSON.stringify(c.budgets.map(({ window, usd, action }) => ({ window, usd, action })));
  const state = (w: string) => c.budgets.find((b) => b.window === w);
  return (
    <div className="flex flex-col gap-2">
      <Label>Spending caps</Label>
      {rows.map((b, i) => {
        const s = state(b.window);
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: draft rows have no id until saved, and their inputs are controlled by index
          <div key={i} className="flex flex-wrap items-center gap-2 text-sm">
            <span>$</span>
            <Input
              type="number"
              min={1}
              className="h-8 w-20"
              value={b.usd}
              onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, usd: Number(e.target.value) } : x)))}
            />
            <span>a</span>
            <NativeSelect
              className="h-8 w-24"
              value={b.window}
              onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, window: e.target.value as Budget["window"] } : x)))}
            >
              <option value="day">day</option>
              <option value="week">week</option>
              <option value="month">month</option>
            </NativeSelect>
            <NativeSelect
              className="h-8 w-40"
              value={b.action}
              onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, action: e.target.value as Budget["action"] } : x)))}
            >
              <option value="warn">then warn</option>
              <option value="hold">then hold it</option>
            </NativeSelect>
            {s ? <span className={cn("text-xs", s.over ? "text-warning" : "text-muted-foreground")}>{usd(s.spent)} spent</span> : null}
            <Button
              size="icon-sm"
              variant="ghost"
              type="button"
              onClick={() => setRows(rows.filter((_, j) => j !== i))}
              aria-label="Remove cap"
            >
              <XIcon />
            </Button>
          </div>
        );
      })}
      <div className="flex gap-2">
        {rows.length < 3 ? (
          <Button
            size="xs"
            variant="outline"
            type="button"
            onClick={() =>
              setRows([
                ...rows,
                {
                  window: (["day", "week", "month"] as const).find((w) => !rows.some((r) => r.window === w)) ?? "month",
                  usd: 20,
                  action: "warn",
                },
              ])
            }
          >
            <PlusIcon /> Add a cap
          </Button>
        ) : null}
        {dirty ? (
          <Button size="xs" type="button" onClick={() => cat.mutate([{ op: "budgets", connection: c.key, budgets: rows }])}>
            Save caps
          </Button>
        ) : null}
      </div>
      <span className="text-xs text-muted-foreground">
        Counted from Radar's own records of what it ran. The provider's own limits still apply; when it reports one, Radar holds this
        connection either way.
      </span>
    </div>
  );
}

function NotesField({ value, placeholder, onSave }: { value: string; placeholder: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(value);
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(v);
      }}
    >
      <Input className="h-8 text-sm" value={v} onChange={(e) => setV(e.target.value)} placeholder={placeholder} />
      {v !== value ? (
        <Button size="xs" type="submit">
          Save
        </Button>
      ) : null}
    </form>
  );
}

// ---------------------------------------------------------------------------------------------------- who runs what

function RoleRow(p: {
  title: string;
  description: string;
  tier?: string;
  states: RouteState[];
  list: string[];
  own: boolean;
  legacy: boolean;
  onChange: (list: string[] | null) => void;
  onAdd: () => void;
  onCustomize?: () => void;
}) {
  const isDefault = p.title === "Default";
  const editable = p.own || isDefault;
  const move = (i: number, d: -1 | 1) => {
    const l = [...p.list];
    const [x] = l.splice(i, 1);
    l.splice(i + d, 0, x as string);
    p.onChange(l);
  };
  return (
    <div className="grid gap-3 px-4 py-3 md:grid-cols-[14rem_1fr]">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className={cn("font-medium", isDefault ? "text-heading" : "font-mono text-sm")}>{p.title}</span>
          {p.tier === "small" ? (
            <Tip label="Radar gives this role a smaller, cheaper model by default">
              <Badge>light</Badge>
            </Tip>
          ) : null}
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">{p.description}</p>
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        {!editable ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-muted-foreground">{p.legacy ? "Uses the harness setting:" : "Uses the default:"}</span>
            {p.states.map((s) => (
              <RouteChip key={s.route} s={s} compact />
            ))}
            {!p.legacy ? (
              <Button size="xs" variant="ghost" onClick={p.onCustomize}>
                Choose for this role
              </Button>
            ) : null}
          </div>
        ) : (
          <>
            {p.list.length ? (
              <ol className="flex flex-col gap-1.5">
                {p.list.map((route, i) => {
                  const s = p.states.find((x) => x.route === route) ?? p.states[i];
                  return (
                    // biome-ignore lint/suspicious/noArrayIndexKey: a hand-edited config can list a route twice, so the route alone isn't unique
                    <li key={`${route}-${i}`} className="flex items-center gap-2">
                      <span className="w-14 shrink-0 text-xs text-muted-foreground">{i === 0 ? "First" : "Then"}</span>
                      {s ? <RouteChip s={s} /> : <span className="font-mono text-sm">{route}</span>}
                      <div className="ml-auto flex shrink-0 items-center">
                        <TestButton route={route} />
                        <Tip label="Try it earlier">
                          <Button size="icon-sm" variant="ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up">
                            <ArrowUpIcon />
                          </Button>
                        </Tip>
                        <Tip label="Try it later">
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            disabled={i === p.list.length - 1}
                            onClick={() => move(i, 1)}
                            aria-label="Move down"
                          >
                            <ArrowDownIcon />
                          </Button>
                        </Tip>
                        <Tip label="Remove">
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            onClick={() => p.onChange(p.list.filter((_, j) => j !== i))}
                            aria-label="Remove"
                          >
                            <XIcon />
                          </Button>
                        </Tip>
                      </div>
                    </li>
                  );
                })}
              </ol>
            ) : isDefault && p.legacy ? (
              <span className="text-sm text-muted-foreground">
                Not set: the harness setting decides ({p.states.map((s) => describe(s.route).name).join(", ")}).
              </span>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button size="xs" variant="outline" onClick={p.onAdd}>
                <PlusIcon /> {p.list.length ? "Add a fallback" : "Choose a configuration"}
              </Button>
              {p.own && !isDefault ? (
                <Button size="xs" variant="ghost" onClick={() => p.onChange(null)}>
                  Use the default instead
                </Button>
              ) : null}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function RouteChip({ s, compact }: { s: RouteState; compact?: boolean }) {
  const d = describe(s.route);
  const st = STATE[s.state];
  const meta = [price(s.offer?.cost, s.offer?.custom, s.route), record(s.stats)].filter(Boolean).join(" · ");
  return (
    <Tip
      label={
        <span>
          {st.label}
          {s.why ? `: ${s.why}` : ""}
          {s.warning ? (
            <>
              <br />
              {s.warning}
            </>
          ) : null}
          {s.data.trains !== "no" ? (
            <>
              <br />
              {TRAINS[s.data.trains].about}: {s.data.why}
            </>
          ) : null}
          <br />
          <span className="font-mono text-xs">{s.route}</span>
        </span>
      }
    >
      <span
        className={cn(
          "inline-flex min-w-0 items-center gap-2 rounded-md border bg-background px-2.5 py-1",
          s.state !== "ok" && "border-dashed",
        )}
      >
        <span className={cn("size-2 shrink-0 rounded-full", st.dot)} role="img" aria-label={st.label} />
        <span className="truncate text-sm text-heading">{d.name}</span>
        {s.warning ? <ShieldAlertIcon className="size-3.5 shrink-0 text-warning" aria-label="its veto is advisory" /> : null}
        {s.data.trains === "may" || s.data.trains === "unknown" ? (
          <EyeOffIcon className="size-3.5 shrink-0 text-destructive" aria-label={TRAINS[s.data.trains].about} />
        ) : null}
        {d.effort ? (
          <Badge variant="secondary" className="shrink-0">
            {d.effort}
          </Badge>
        ) : null}
        <span className="shrink-0 text-xs text-muted-foreground">{d.where}</span>
        {!compact && meta ? <span className="hidden shrink-0 text-xs text-muted-foreground xl:inline">· {meta}</span> : null}
      </span>
    </Tip>
  );
}

function TestButton({ route }: { route: string }) {
  const t = useAction(
    () => api<TestResult>(`/api/models/test`, { method: "POST", body: { route } }),
    () => null,
  );
  const run = () =>
    t.mutate(undefined, {
      onSuccess: (r) =>
        r.ok
          ? toast.success(`${describe(route).name} works`, {
              description: `It used a tool to read a file and answered correctly in ${(r.ms / 1000).toFixed(1)}s${r.usd ? `, for $${r.usd.toFixed(4)}` : ""}.`,
            })
          : toast.error(`${describe(route).name} didn't pass`, { description: r.error ?? "unknown" }),
    });
  return (
    <Tip label="Test it: one small task that needs a tool call">
      <Button size="icon-sm" variant="ghost" onClick={run} disabled={t.isPending} aria-label="Test">
        {t.isPending ? <Loader2Icon className="animate-spin" /> : <FlaskConicalIcon />}
      </Button>
    </Tip>
  );
}

/** Choose a configuration: a model that's switched on, then its effort. */
function ConfigPicker(p: {
  open: boolean;
  tree: HarnessNode[];
  exclude: string[];
  title: string;
  onClose: () => void;
  onPick: (route: string) => void;
}) {
  const [q, setQ] = useState("");
  const [chosen, setChosen] = useState<ModelNode | null>(null);
  const models = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return p.tree
      .filter((h) => h.enabled && h.installed)
      .flatMap((h) =>
        h.connections.filter((c) => c.enabled && c.ready).flatMap((c) => c.models.filter((m) => m.enabled).map((m) => ({ m, c }))),
      )
      .filter(({ m }) => words.every((w) => m.route.toLowerCase().includes(w)));
  }, [p.tree, q]);
  const close = () => {
    setChosen(null);
    setQ("");
    p.onClose();
  };
  const pick = (route: string) => {
    setChosen(null);
    setQ("");
    p.onPick(route);
  };
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogTitle>{p.title}</DialogTitle>
        {!chosen ? (
          <>
            <DialogDescription>
              The models you've switched on, with their price per million tokens (in / out) and their record here. Switch more on under
              “What Radar may use”.
            </DialogDescription>
            <div className="relative">
              <SearchIcon className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
              <Input
                autoFocus
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search: opus, deepseek, qwen…"
                className="pl-8"
              />
            </div>
            <div className="max-h-[55vh] overflow-y-auto rounded-md border">
              {models.length ? (
                models.map(({ m, c }) => {
                  const d = describe(m.route);
                  return (
                    <button
                      key={m.route}
                      type="button"
                      onClick={() => (m.efforts.some((e) => e.enabled) ? setChosen(m) : pick(m.route))}
                      className="flex w-full items-center gap-3 border-b px-3 py-2 text-left last:border-0 hover:bg-accent"
                    >
                      {m.route.startsWith("claude") ? (
                        <BotIcon className="size-4 shrink-0 text-primary" />
                      ) : m.custom ? (
                        <ServerIcon className="size-4 shrink-0 text-primary" />
                      ) : (
                        <SparklesIcon className="size-4 shrink-0 text-muted-foreground" />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-heading">
                          {d.name} <span className="text-xs text-muted-foreground">{c.name}</span>
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {record(m.stats) ?? "no runs here yet"}
                          {m.notes ? ` · ${m.notes}` : ""}
                        </span>
                      </span>
                      <span className="w-36 shrink-0 text-right text-xs text-muted-foreground">
                        {price(m.cost, m.custom, m.route) ?? "price unknown"}
                      </span>
                    </button>
                  );
                })
              ) : (
                <p className="p-6 text-center text-sm text-muted-foreground">
                  No models switched on match. Switch some on under “What Radar may use”.
                </p>
              )}
            </div>
          </>
        ) : (
          <>
            <DialogDescription>
              How hard should {describe(chosen.route).name} think here? “The ticket's” uses each ticket's own effort, moved to the nearest
              level you've left on.
            </DialogDescription>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={p.exclude.includes(chosen.route)} onClick={() => pick(chosen.route)}>
                The ticket's
              </Button>
              {chosen.efforts
                .filter((e) => e.enabled)
                .map((e) => (
                  <Button
                    key={e.level}
                    variant="outline"
                    disabled={p.exclude.includes(`${chosen.route}@${e.level}`)}
                    onClick={() => pick(`${chosen.route}@${e.level}`)}
                  >
                    {e.level}
                  </Button>
                ))}
            </div>
            <div>
              <Button variant="ghost" size="sm" onClick={() => setChosen(null)}>
                Back
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------- keys and servers

function KeyDialog({
  provider,
  providers,
  onClose,
  onSaved,
}: {
  provider: string | null;
  providers: ConnectionNode[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const uid = useId();
  const [chosen, setChosen] = useState("");
  const [key, setKey] = useState("");
  const id = provider || chosen || providers.find((p) => !p.ready)?.id || "";
  const save = useAction((v: { provider: string; key: string }) =>
    api<{ message: string }>(`/api/models/key`, { method: "POST", body: v }),
  );
  const close = () => {
    setKey("");
    setChosen("");
    onClose();
  };
  return (
    <Dialog open={provider !== null} onOpenChange={(o) => !o && close()}>
      <DialogContent>
        <DialogTitle>
          {provider ? `${providers.find((p) => p.id === provider)?.name}: API key` : "Connect a provider with an API key"}
        </DialogTitle>
        <DialogDescription>
          Saved in pi's own credential file on this machine (readable only by you) and checked straight away. Radar never shows it again.
          Its models start switched off: pick the ones you want afterwards.
        </DialogDescription>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(
              { provider: id, key },
              {
                onSuccess: () => {
                  close();
                  onSaved();
                },
              },
            );
          }}
        >
          {!provider ? (
            <label htmlFor={`${uid}-provider`} className="flex flex-col gap-1.5">
              <Label>Provider</Label>
              <NativeSelect id={`${uid}-provider`} value={id} onChange={(e) => setChosen(e.target.value)}>
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.ready ? " (connected)" : ""}
                  </option>
                ))}
              </NativeSelect>
              <span className="text-xs text-muted-foreground">OpenRouter gives one key for hundreds of models from every major lab.</span>
            </label>
          ) : null}
          <label htmlFor={`${uid}-key`} className="flex flex-col gap-1.5">
            <Label>API key</Label>
            <Input
              id={`${uid}-key`}
              type="password"
              autoComplete="off"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="Paste it here"
              autoFocus
            />
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={!key.trim() || !id || save.isPending}>
              {save.isPending ? "Checking…" : "Save and check"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const PRESETS = [
  {
    id: "ollama",
    name: "Ollama",
    url: "http://127.0.0.1:11434/v1",
    hint: "Run `ollama serve`. Use a model with tool calling (qwen3-coder, gpt-oss) and raise its context: OLLAMA_CONTEXT_LENGTH=32768.",
  },
  {
    id: "lmstudio",
    name: "LM Studio",
    url: "http://127.0.0.1:1234/v1",
    hint: "Start the server in LM Studio's Developer tab with a model loaded.",
  },
  {
    id: "llamacpp",
    name: "llama.cpp",
    url: "http://127.0.0.1:9931/v1",
    hint: "Run `llama serve -ngl all -c 32768`: it loads models on demand.",
  },
  {
    id: "vllm",
    name: "vLLM",
    url: "http://127.0.0.1:8000/v1",
    hint: "Run `vllm serve <model> --enable-auto-tool-choice --tool-call-parser <parser>`.",
  },
  { id: "custom", name: "Something else", url: "", hint: "Any server with an OpenAI-compatible API, on this machine or your network." },
];

function ServerDialog({ open, taken, onClose, onSaved }: { open: boolean; taken: string[]; onClose: () => void; onSaved: () => void }) {
  const uid = useId();
  const [preset, setPreset] = useState(PRESETS[0] as (typeof PRESETS)[number]);
  const [name, setName] = useState("Ollama");
  const [id, setId] = useState("ollama");
  const [url, setUrl] = useState(PRESETS[0]?.url ?? "");
  const [key, setKey] = useState("");
  const [found, setFound] = useState<string[] | null>(null);
  const [picked, setPicked] = useState<Record<string, number>>({});
  const probe = useAction(
    () =>
      api<{ ok: boolean; models?: string[]; why?: string }>(`/api/models/servers/probe`, {
        method: "POST",
        body: { baseUrl: url, apiKey: key || null },
      }),
    () => null,
  );
  const save = useAction(() =>
    api<{ message: string }>(`/api/models/servers`, {
      method: "POST",
      body: { id, name, baseUrl: url, apiKey: key || null, models: Object.entries(picked).map(([m, context]) => ({ id: m, context })) },
    }),
  );
  const reset = () => {
    setFound(null);
    setPicked({});
  };
  const choose = (p: (typeof PRESETS)[number]) => {
    setPreset(p);
    setUrl(p.url);
    const base = p.id === "custom" ? "box" : p.id;
    let n = base;
    for (let i = 2; taken.includes(n); i++) n = `${base}-${i}`;
    setId(n);
    setName(p.id === "custom" ? "" : p.name);
    reset();
  };
  const find = () =>
    probe.mutate(undefined, {
      onSuccess: (r) => {
        if (!r.ok) return toast.error("Couldn't list its models", { description: r.why });
        setFound(r.models ?? []);
        if ((r.models ?? []).length === 1) setPicked({ [(r.models ?? [])[0] as string]: 32768 });
      },
    });
  const close = () => {
    reset();
    onClose();
  };
  const idOk = /^[a-z][a-z0-9-]{1,30}$/.test(id) && !taken.includes(id);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="sm:max-w-xl">
        <DialogTitle>Add a server you run</DialogTitle>
        <DialogDescription>
          Radar adds it to pi's settings on this machine as a connection of its own; its models are switched on and cost nothing.
        </DialogDescription>
        <div className="flex flex-wrap gap-1.5">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => choose(p)}
              className={cn(
                "rounded-md border px-3 py-1.5 text-sm",
                p.id === preset.id ? "border-primary bg-primary/10 text-heading" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {p.name}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{preset.hint}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label htmlFor={`${uid}-address`} className="flex flex-col gap-1.5 sm:col-span-2">
            <Label>Address</Label>
            <Input
              id={`${uid}-address`}
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                reset();
              }}
              placeholder="http://192.168.1.20:11434/v1"
            />
          </label>
          <label htmlFor={`${uid}-name`} className="flex flex-col gap-1.5">
            <Label>Name</Label>
            <Input id={`${uid}-name`} value={name} onChange={(e) => setName(e.target.value)} placeholder="GPU box" />
          </label>
          <label htmlFor={`${uid}-id`} className="flex flex-col gap-1.5">
            <Label>
              Short id <span className="font-normal text-muted-foreground">(pi/{id || "id"}/…)</span>
            </Label>
            <Input id={`${uid}-id`} value={id} onChange={(e) => setId(e.target.value.toLowerCase())} aria-invalid={!idOk} />
          </label>
          <label htmlFor={`${uid}-key`} className="flex flex-col gap-1.5 sm:col-span-2">
            <Label>
              API key <span className="font-normal text-muted-foreground">(only if the server asks for one)</span>
            </Label>
            <Input id={`${uid}-key`} type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} />
          </label>
        </div>
        {found === null ? (
          <Button variant="outline" onClick={find} disabled={!url || probe.isPending}>
            {probe.isPending ? <Loader2Icon className="animate-spin" /> : <SearchIcon />} Find its models
          </Button>
        ) : (
          <div className="flex flex-col gap-2">
            <Label>
              Which models?{" "}
              <span className="font-normal text-muted-foreground">Give each its context window: 32K or more for real work.</span>
            </Label>
            <ul className="max-h-60 divide-y overflow-y-auto rounded-md border">
              {found.map((m) => (
                <li key={m} className="flex items-center gap-2 px-3 py-1.5">
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={m in picked}
                    onChange={(e) =>
                      setPicked((cur) => {
                        const n = { ...cur };
                        if (e.target.checked) n[m] = 32768;
                        else delete n[m];
                        return n;
                      })
                    }
                    aria-label={m}
                  />
                  <span className="min-w-0 flex-1 truncate font-mono text-sm">{m}</span>
                  {m in picked ? (
                    <NativeSelect
                      className="h-7 w-28 text-xs"
                      value={picked[m]}
                      onChange={(e) => setPicked((cur) => ({ ...cur, [m]: Number(e.target.value) }))}
                    >
                      {[8192, 16384, 32768, 65536, 131072, 262144].map((n) => (
                        <option key={n} value={n}>
                          {n / 1024}K
                        </option>
                      ))}
                    </NativeSelect>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={!idOk || !name.trim() || !Object.keys(picked).length || save.isPending}
            onClick={() =>
              save.mutate(undefined, {
                onSuccess: () => {
                  close();
                  onSaved();
                },
              })
            }
          >
            Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------- usage

function Usage({ v }: { v: ModelsView }) {
  return (
    <div className="rounded-lg border bg-card">
      <div className="border-b px-4 py-3">
        <h3 className="font-heading text-heading">Last 7 days</h3>
        <p className="text-sm text-muted-foreground">
          Runs and cost by configuration. On a subscription, cost is what the same tokens would cost through the API.
        </p>
      </div>
      <ul className="divide-y">
        {v.usage.map((u) => (
          <li key={u.route} className="flex items-center gap-3 px-4 py-2 text-sm">
            <span className="min-w-0 flex-1 truncate">
              {describe(u.route).name} <span className="text-xs text-muted-foreground">{describe(u.route).where}</span>
            </span>
            <span className="w-24 text-right text-muted-foreground">{u.runs} runs</span>
            <span className="w-24 text-right tabular-nums text-heading">${u.usd.toFixed(2)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
