// Roles: the kinds of agent Radar runs (src/roles/, `radar role`). Each says what it's for, which is what the lead reads
// when it gives a ticket a role; each has its own prompt, skills, tools and models. You can change any of them, make
// your own, and take a change back. What a role may do (its tools, read-only) is yours alone: the lead can't change it.
import { HistoryIcon, LockIcon, PlusIcon, UserRoundIcon } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { Confirm } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input, Label, NativeSelect, Textarea } from "@/components/ui/input";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { Switch } from "@/components/ui/switch";
import { api, type RoleChange, type RoleInfo, type RolePatch, type RolesView, useAction, useApi } from "@/lib/api";
import { cn, when } from "@/lib/utils";
import { RoleModels } from "./Models";

const TOOL_ABOUT: Record<string, string> = {
  read: "read files",
  write: "write files",
  edit: "edit files",
  bash: "run commands",
  grep: "search files",
  find: "find files",
  web: "search and read the web",
  artifacts: "publish pages",
};
const origin = (r: RoleInfo) => (r.layer === "app" ? null : r.builtIn ? "edited" : "yours");

export function Roles() {
  const v = useApi<RolesView>("/api/roles");
  const [adding, setAdding] = useState(false);
  const [showSystem, setShowSystem] = useState(false);
  const roles = v.data?.roles ?? [];
  const workers = roles.filter((r) => r.kind === "worker");
  const system = roles.filter((r) => r.kind === "system");
  return (
    <>
      <PageHeader
        title="Roles"
        sub="The kinds of agent Radar runs. Each says what it's for, which is how the lead chooses a ticket's role, and has its own prompt, skills, tools and models. Change any of them, or make your own; every change can be taken back."
      >
        <Button size="sm" onClick={() => setAdding(true)}>
          <PlusIcon /> New role
        </Button>
      </PageHeader>
      {v.isLoading || !v.data ? (
        <Skeleton className="h-64" />
      ) : (
        <div className="flex flex-col gap-6">
          <RoleList
            title="For tickets"
            about="The lead gives each ticket one of these. With none named, a ticket with a repo gets coder, and one without gets researcher."
            roles={workers}
          />
          <section className="flex flex-col gap-2">
            <button
              type="button"
              className="w-fit text-sm text-muted-foreground hover:text-foreground"
              onClick={() => setShowSystem((s) => !s)}
            >
              {showSystem ? "Hide" : "Show"} Radar's own roles ({system.length}): the lead, the reviewers at the gate, the ingester…
            </button>
            {showSystem ? (
              <RoleList
                title="Radar's own"
                about="Radar runs these itself; tickets don't name them. You can still change their prompt, skills and models."
                roles={system}
              />
            ) : null}
          </section>
          <History items={v.data.history} />
        </div>
      )}
      <NewRole open={adding} onClose={() => setAdding(false)} roles={workers} />
    </>
  );
}

function RoleList({ title, about, roles }: { title: string; about: string; roles: RoleInfo[] }) {
  return (
    <section className="rounded-lg border bg-card">
      <div className="border-b px-4 py-3">
        <h2 className="font-heading text-heading">{title}</h2>
        <p className="text-sm text-muted-foreground">{about}</p>
      </div>
      <ul className="divide-y">
        {roles.map((r) => (
          <li key={r.name}>
            <a
              href={`#/roles/${encodeURIComponent(r.name)}`}
              className="grid gap-1 px-4 py-3 hover:bg-muted/40 md:grid-cols-[12rem_1fr_auto] md:items-center md:gap-4"
            >
              <span className="flex items-center gap-2 font-mono text-sm">
                {r.name}
                {origin(r) ? <Badge variant="secondary">{origin(r)}</Badge> : null}
              </span>
              <span className="min-w-0 text-sm text-muted-foreground">{r.useFor || r.description}</span>
              <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                {r.readOnly ? (
                  <Badge variant="outline">
                    <LockIcon /> read-only
                  </Badge>
                ) : null}
                {r.tier === "small" ? <Badge>light</Badge> : null}
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function History({ items, role }: { items: RoleChange[]; role?: string }) {
  const restore = useAction((seq: number) => api<{ message: string }>("/api/roles/restore", { method: "POST", body: { seq } }));
  const [asking, setAsking] = useState<RoleChange | null>(null);
  const list = role ? items.filter((x) => x.role === role) : items;
  if (!list.length) return null;
  return (
    <section className="rounded-lg border bg-card">
      <div className="flex items-center gap-2 border-b px-4 py-3">
        <HistoryIcon className="size-4 text-muted-foreground" />
        <h2 className="font-heading text-heading">Changes</h2>
      </div>
      <ul className="divide-y">
        {list.slice(0, 20).map((c) => (
          <li key={c.seq} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm">
            <span className="w-12 font-mono text-xs text-muted-foreground">#{c.seq}</span>
            {role ? null : (
              <a href={`#/roles/${encodeURIComponent(c.role)}`} className="font-mono">
                {c.role}
              </a>
            )}
            <span className="min-w-0 flex-1">{c.what}</span>
            <span className="text-xs text-muted-foreground">
              {c.actor} · {when(c.at)}
            </span>
            <Button size="xs" variant="ghost" onClick={() => setAsking(c)}>
              Undo
            </Button>
          </li>
        ))}
      </ul>
      <Confirm
        open={asking !== null}
        onOpenChange={(o) => !o && setAsking(null)}
        title={`Undo change #${asking?.seq}?`}
        description={`${asking?.role} goes back to what it was before this change (${asking?.what}). The undo is itself a change, so you can take it back too.`}
        confirm="Undo"
        onConfirm={() => asking && restore.mutate(asking.seq)}
      />
    </section>
  );
}

function NewRole({ open, onClose, roles }: { open: boolean; onClose: () => void; roles: RoleInfo[] }) {
  const [f, setF] = useState({ name: "", description: "", use_for: "", from: "" });
  const create = useAction(
    (b: typeof f) => api<RoleInfo>("/api/roles", { method: "POST", body: { ...b, from: b.from || undefined } }),
    (r) => {
      onClose();
      setF({ name: "", description: "", use_for: "", from: "" });
      location.hash = `#/roles/${encodeURIComponent(r.name)}`;
      return `Created ${r.name}`;
    },
  );
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogTitle>A role of your own</DialogTitle>
        <DialogDescription>
          Say what it's for in a line: the lead reads that when it chooses a ticket's role. You can change its prompt, skills, tools and
          models next.
        </DialogDescription>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate(f);
          }}
        >
          <Label className="flex flex-col gap-1.5">
            Name
            <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value.toLowerCase() })} placeholder="triage" autoFocus />
          </Label>
          <Label className="flex flex-col gap-1.5">
            What it is
            <Input
              value={f.description}
              onChange={(e) => setF({ ...f, description: e.target.value })}
              placeholder="Sorts incoming bug reports"
            />
          </Label>
          <Label className="flex flex-col gap-1.5">
            What it's for
            <Textarea
              value={f.use_for}
              onChange={(e) => setF({ ...f, use_for: e.target.value })}
              placeholder="Bug reports and support threads that need a first read: reproduce, label, say who should take it."
            />
          </Label>
          <Label className="flex flex-col gap-1.5">
            Start from
            <NativeSelect value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })}>
              <option value="">A blank role (read-only, research tools)</option>
              {roles.map((r) => (
                <option key={r.name} value={r.name}>
                  A copy of {r.name} (its prompt and tools)
                </option>
              ))}
            </NativeSelect>
          </Label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.isPending || !f.name || !f.description || !f.use_for}>
              Create
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------- one role

type Form = {
  description: string;
  use_for: string;
  prompt: string;
  tier: "frontier" | "small";
  skills: string[];
  domains: string;
  budget: string;
  tools: string[];
  read_only: boolean;
};
const formOf = (r: RoleInfo): Form => ({
  description: r.description,
  use_for: r.useFor,
  prompt: r.body,
  tier: r.tier,
  skills: r.skills,
  domains: r.domains.join(", "),
  budget: String(r.budget),
  tools: r.tools,
  read_only: r.readOnly,
});
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** What changed between the role and the form: only that is sent, so the change log names it. */
function diff(r: RoleInfo, f: Form): RolePatch {
  const p: RolePatch = {};
  const o = formOf(r);
  if (f.description !== o.description) p.description = f.description;
  if (f.use_for !== o.use_for) p.use_for = f.use_for;
  if (f.prompt.trim() !== o.prompt.trim()) p.prompt = f.prompt;
  if (f.tier !== o.tier) p.tier = f.tier;
  if (!same(f.skills, o.skills)) p.skills = f.skills;
  const domains = f.domains
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  if (!same(domains, r.domains)) p.domains = domains;
  if (f.budget !== o.budget) p.budget = Number(f.budget);
  if (!same(f.tools, o.tools)) p.tools = f.tools;
  if (f.read_only !== o.read_only) p.read_only = f.read_only;
  return p;
}

export function RolePage({ name }: { name: string }) {
  const uid = useId();
  const v = useApi<RolesView>("/api/roles");
  const r = v.data?.roles.find((x) => x.name === name);
  const [f, setF] = useState<Form | null>(null);
  // The form follows the saved role until you start editing it, and again after a save or an undo.
  const key = r ? JSON.stringify(formOf(r)) : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the saved form's content, not r, whose identity changes on every refetch and would wipe the edits
  useEffect(() => {
    if (r) setF(formOf(r));
  }, [key]);
  const patch = useMemo(() => (r && f ? diff(r, f) : {}), [r, f]);
  const save = useAction((p: RolePatch) => api<RoleInfo>(`/api/roles/${encodeURIComponent(name)}`, { method: "PATCH", body: p }), "Saved");
  const remove = useAction(
    () => api<{ message: string }>(`/api/roles/${encodeURIComponent(name)}`, { method: "DELETE" }),
    (m) => {
      if (!r?.builtIn) location.hash = "#/roles";
      return m.message;
    },
  );
  const [removing, setRemoving] = useState(false);

  if (v.isLoading || !v.data) return <Skeleton className="h-96" />;
  if (!r || !f)
    return (
      <div className="text-muted-foreground">
        No role {name}.{" "}
        <a className="underline" href="#/roles">
          All roles
        </a>
      </div>
    );
  const dirty = Object.keys(patch).length > 0;
  const skillOptions = [...new Set([...v.data.skills, ...f.skills.filter((s) => s !== "*")])].sort();
  const toggle = (list: string[], x: string, on: boolean) => (on ? [...list, x] : list.filter((y) => y !== x));

  return (
    <>
      <PageHeader
        eyebrow={
          <a href="#/roles" className="hover:underline">
            Roles
          </a>
        }
        title={<span className="font-mono">{r.name}</span>}
        sub={`${r.kind === "worker" ? `Tickets can name it: --role ${r.name}.` : "One of Radar's own roles: Radar runs it itself."} ${r.layer === "app" ? "Radar's built-in role; a change makes it yours." : r.builtIn ? "Your copy of a built-in role." : "A role of your own."}`}
      >
        {r.layer !== "app" ? (
          <Button size="sm" variant="outline" onClick={() => setRemoving(true)}>
            {r.builtIn ? "Back to Radar's" : "Remove"}
          </Button>
        ) : null}
      </PageHeader>

      <form
        className="flex flex-col gap-6"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(patch);
        }}
      >
        <section className="flex flex-col gap-4 rounded-lg border bg-card p-4">
          <Label className="flex flex-col gap-1.5">
            What it is
            <Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
          </Label>
          <Label className="flex flex-col gap-1.5">
            What it's for
            <span className="text-xs font-normal text-muted-foreground">
              The lead reads this when it chooses a ticket's role: the kinds of task, in a line.
            </span>
            <Textarea value={f.use_for} onChange={(e) => setF({ ...f, use_for: e.target.value })} />
          </Label>
        </section>

        <section className="rounded-lg border bg-card">
          <div className="border-b px-4 py-3">
            <h2 className="font-heading text-heading">Models</h2>
            <p className="text-sm text-muted-foreground">
              What this role runs on, with fallbacks. The same as its row under "Who runs what" on the Models page.
            </p>
          </div>
          <RoleModels role={r.name} />
          <div className="flex flex-wrap items-center gap-3 border-t px-4 py-3">
            <Label htmlFor="tier" className="font-normal text-muted-foreground">
              With no models of its own, it gets
            </Label>
            <NativeSelect
              id="tier"
              className="w-auto"
              value={f.tier}
              onChange={(e) => setF({ ...f, tier: e.target.value as Form["tier"] })}
            >
              <option value="frontier">a frontier model</option>
              <option value="small">a small, cheaper model</option>
            </NativeSelect>
          </div>
        </section>

        <section className="rounded-lg border bg-card">
          <div className="flex items-start gap-2 border-b px-4 py-3">
            <UserRoundIcon className="mt-1 size-4 shrink-0 text-muted-foreground" />
            <div>
              <h2 className="font-heading text-heading">What it may do</h2>
              <p className="text-sm text-muted-foreground">
                Yours alone to change: the lead can't widen a role's tools, even when you ask it to.
              </p>
            </div>
          </div>
          <div className="flex flex-col gap-4 p-4">
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {v.data.tools.map((t, i) => (
                <label key={t} htmlFor={`${uid}-tool-${i}`} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    id={`${uid}-tool-${i}`}
                    checked={f.tools.includes(t)}
                    onCheckedChange={(on) => setF({ ...f, tools: toggle(f.tools, t, on === true) })}
                  />
                  <span className="font-mono">{t}</span>
                  <span className="text-xs text-muted-foreground">{TOOL_ABOUT[t]}</span>
                </label>
              ))}
            </div>
            <label htmlFor={`${uid}-read-only`} className="flex items-center gap-3 text-sm">
              <Switch id={`${uid}-read-only`} checked={f.read_only} onCheckedChange={(on) => setF({ ...f, read_only: on })} />
              <span>
                Read-only: it may run only commands that change nothing
                {f.read_only ? "" : ". Off: it can change files and run anything its tools allow, within Radar's rules"}.
              </span>
            </label>
          </div>
        </section>

        <section className="flex flex-col gap-4 rounded-lg border bg-card p-4">
          <div>
            <h2 className="font-heading text-heading">Skills</h2>
            <p className="text-sm text-muted-foreground">The how-tos it can see. {f.skills.includes("*") ? "It sees every skill." : ""}</p>
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {skillOptions.map((s, i) => (
              <label
                key={s}
                htmlFor={`${uid}-skill-${i}`}
                className={cn("flex items-center gap-2 text-sm", f.skills.includes("*") && "opacity-60")}
              >
                <Checkbox
                  id={`${uid}-skill-${i}`}
                  disabled={f.skills.includes("*")}
                  checked={f.skills.includes("*") || f.skills.includes(s)}
                  onCheckedChange={(on) => setF({ ...f, skills: toggle(f.skills, s, on === true) })}
                />
                <span className="font-mono">{s}</span>
              </label>
            ))}
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <Label className="flex flex-col gap-1.5">
              Rule domains
              <span className="text-xs font-normal text-muted-foreground">
                Which of your rules it's given (code, comms, docs, process…), comma-separated.
              </span>
              <Input value={f.domains} onChange={(e) => setF({ ...f, domains: e.target.value })} />
            </Label>
            <Label className="flex flex-col gap-1.5">
              Starting context, in tokens
              <span className="text-xs font-normal text-muted-foreground">How much its compiled prompt may take, 1000 to 60000.</span>
              <Input
                type="number"
                min={1000}
                max={60000}
                step={500}
                value={f.budget}
                onChange={(e) => setF({ ...f, budget: e.target.value })}
              />
            </Label>
          </div>
        </section>

        <section className="flex flex-col gap-2 rounded-lg border bg-card p-4">
          <h2 className="font-heading text-heading">Prompt</h2>
          <p className="text-sm text-muted-foreground">What it's told, after who Radar is and before its task. Markdown.</p>
          <Textarea
            className="min-h-80 font-mono text-xs leading-relaxed"
            value={f.prompt}
            onChange={(e) => setF({ ...f, prompt: e.target.value })}
          />
        </section>

        <div className="sticky bottom-0 -mx-1 flex flex-wrap items-center justify-end gap-2 border-t bg-background/95 px-1 py-3 backdrop-blur">
          {dirty ? (
            <span className="mr-auto text-sm text-muted-foreground">
              Changed: {Object.keys(patch).join(", ").replace("use_for", "what it's for").replace("read_only", "read-only")}
            </span>
          ) : null}
          <Button type="button" variant="outline" disabled={!dirty} onClick={() => setF(formOf(r))}>
            Discard
          </Button>
          <Button type="submit" disabled={!dirty || save.isPending}>
            Save
          </Button>
        </div>
      </form>

      <div className="mt-6">
        <History items={v.data.history} role={r.name} />
      </div>
      <p className="mt-4 text-xs text-muted-foreground">
        Its file: <code className="font-mono">{r.path}</code>. The terminal has all of this:{" "}
        <code className="font-mono">radar role show {r.name}</code>.
      </p>

      <Confirm
        open={removing}
        onOpenChange={setRemoving}
        destructive={!r.builtIn}
        title={r.builtIn ? `Put ${r.name} back to Radar's?` : `Remove ${r.name}?`}
        description={
          r.builtIn
            ? "Your changes go, and Radar's built-in role is used again. You can undo it from the changes below."
            : "Tickets can't name it any more. You can undo it from the changes on the Roles page."
        }
        confirm={r.builtIn ? "Put it back" : "Remove"}
        onConfirm={() => remove.mutate()}
      />
    </>
  );
}
