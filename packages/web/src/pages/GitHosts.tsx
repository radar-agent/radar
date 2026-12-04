import { CopyIcon, GitBranchIcon, PlusIcon, TriangleAlertIcon, WebhookIcon } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { api, useAction, useApi } from "@/lib/api";

type Kind = "github" | "forgejo" | "gitea" | "gitlab";
type ForgeView = {
  host: string;
  kind: Kind;
  url?: string;
  secret?: string;
  user?: string;
  owners?: string[];
  hook?: string;
  repos: string[];
  tokenSet: boolean;
  hookUrls: string[];
};
type View = { forges: ForgeView[]; github: string[]; unknown: string[]; hookPort: number };
type Hook = { urls: string[]; secret: string; events: string; vaultName: string; port: number };

const KIND_LABEL: Record<Kind, string> = { github: "GitHub", forgejo: "Forgejo", gitea: "Gitea", gitlab: "GitLab" };
const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => toast.success("Copied"));

export function GitHosts() {
  const v = useApi<View>("/api/forges");
  return (
    <>
      <PageHeader
        title="Git hosts"
        sub="Where your repos' pull requests live. Radar opens, follows and works on them on GitHub through the GitHub CLI's login, and on Forgejo and Gitea servers you connect here. Branches push to any host, connected or not."
      />
      {v.isLoading || !v.data ? (
        <Skeleton className="h-64" />
      ) : (
        <div className="flex flex-col gap-6">
          <GithubCard repos={v.data.github} />
          {v.data.forges.map((f) => (
            <HostCard key={`${f.host}~${f.user ?? ""}`} f={f} hookPort={v.data.hookPort} />
          ))}
          {v.data.unknown.length ? (
            <section className="flex items-start gap-2 rounded-lg border bg-muted/40 px-5 py-3 text-sm">
              <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0">
                Repos whose remote is on no host Radar knows, so their branches push but no pull requests open:{" "}
                <strong>{v.data.unknown.join(", ")}</strong>. If that's a Forgejo or Gitea server, connect it below.
              </span>
            </section>
          ) : null}
          <AddHost />
        </div>
      )}
    </>
  );
}

function GithubCard({ repos }: { repos: string[] }) {
  return (
    <section className="rounded-lg border bg-card px-5 py-4">
      <div className="flex flex-wrap items-center gap-3">
        <GitBranchIcon className="size-5 text-primary" />
        <div className="min-w-[12rem] flex-1">
          <h2 className="font-heading text-lg text-heading">github.com</h2>
          <p className="text-sm text-muted-foreground">
            Through the GitHub CLI's active login (<code className="font-mono">gh auth login</code>). Nothing to connect here; add GitHub
            below only to use another gh account for some repos.
          </p>
        </div>
        <Badge variant="signal">GitHub</Badge>
      </div>
      <p className="mt-3 break-words text-sm text-muted-foreground">
        {repos.length ? <>Repos on the active login: {repos.join(", ")}</> : "No repos use the active login."}
      </p>
    </section>
  );
}

function HostCard({ f, hookPort }: { f: ForgeView; hookPort: number }) {
  const test = useAction(
    () => api<{ ok: boolean; message: string }>(`/api/forges/${encodeURIComponent(f.host)}/test`, { method: "POST" }),
    (r) => (r.ok ? r.message : null),
  );
  const remove = useAction(() => api(`/api/forges/${encodeURIComponent(f.host)}`, { method: "DELETE" }));
  const [hook, setHook] = useState<Hook | null>(null);
  const makeHook = useAction(
    () => api<Hook>(`/api/forges/${encodeURIComponent(f.host)}/hook`, { method: "POST" }),
    (r) => {
      setHook(r);
      return null;
    },
  );
  const failed = test.data && !test.data.ok ? test.data.message : null;
  return (
    <section className="rounded-lg border bg-card">
      <div className="flex flex-wrap items-center gap-3 border-b px-5 py-4">
        <GitBranchIcon className="size-5 text-primary" />
        <div className="min-w-[12rem] flex-1">
          <h2 className="break-words font-heading text-lg text-heading">{f.host}</h2>
          <p className="break-words text-sm text-muted-foreground">
            {[
              f.url,
              f.user ? `as ${f.user}` : null,
              f.owners?.length ? `for ${f.owners.join(", ")}` : null,
              f.secret ? `token in the vault as ${f.secret}` : null,
            ]
              .filter(Boolean)
              .join(" · ") || "the GitHub CLI's login"}
          </p>
        </div>
        <Badge variant="signal">{KIND_LABEL[f.kind]}</Badge>
        <Button size="sm" variant="outline" disabled={test.isPending} onClick={() => test.mutate()}>
          Test
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            if (
              confirm(
                `Forget ${f.host}? Its repos' branches still push, but their pull requests aren't followed. Its token stays in the vault.`,
              )
            )
              remove.mutate();
          }}
        >
          Remove
        </Button>
      </div>
      {!f.tokenSet || failed ? (
        <p className="flex items-start gap-2 border-b bg-muted/40 px-5 py-3 text-sm">
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
          <span className="min-w-0 break-words">
            {failed ??
              `${f.secret} isn't in Radar's vault: its pull requests can't be read until it is (add the host again with its token).`}
          </span>
        </p>
      ) : null}
      <div className="grid gap-6 p-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="min-w-0">
          <h3 className="text-sm font-medium">Repos</h3>
          <p className="mt-1 break-words text-sm text-muted-foreground">
            {f.repos.length ? f.repos.join(", ") : "None of your repos' remotes are on it yet."}
          </p>
        </div>
        <div className="min-w-0">
          <h3 className="flex items-center gap-1.5 text-sm font-medium">
            <WebhookIcon className="size-4" /> Webhook
          </h3>
          {hook ? (
            <div className="mt-2 flex flex-col gap-2 text-sm">
              <p>In {f.host}, add a webhook to each repo (or its organisation):</p>
              <Field label="Target URL" value={hook.urls[0] ?? ""} />
              {hook.urls.length > 1 ? (
                <p className="break-words text-xs text-muted-foreground">
                  Or {hook.urls.slice(1).join(", ")}: whichever {f.host} can reach.
                </p>
              ) : null}
              <Field label="Secret" value={hook.secret} />
              <p className="text-muted-foreground">
                Content type <code className="font-mono">application/json</code>; events: {hook.events}. The secret is shown once. Radar
                listens from its next start.
              </p>
            </div>
          ) : (
            <div className="mt-1 flex flex-col items-start gap-2 text-sm text-muted-foreground">
              <p>
                {f.hook
                  ? `Set up: Radar reads ${f.host}'s pull requests as soon as it says one changed, at ${f.hookUrls[0] ?? `port ${hookPort}`}.`
                  : "Radar reads its pull requests once a minute. A webhook makes it read as soon as one changes."}
              </p>
              {f.kind !== "github" ? (
                <p className="text-xs">
                  Forgejo and Gitea send webhooks to your own network only when their <code className="font-mono">app.ini</code> allows it:{" "}
                  <code className="font-mono">[webhook] ALLOWED_HOST_LIST = private</code>.
                </p>
              ) : null}
              <Button size="sm" variant="outline" disabled={makeHook.isPending || !hookPort} onClick={() => makeHook.mutate()}>
                {f.hook ? "Make a new secret" : "Set up a webhook"}
              </Button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="w-24 shrink-0 text-xs text-muted-foreground">{label}</span>
      <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 font-mono text-xs">{value}</code>
      <Button size="xs" variant="outline" onClick={() => copy(value)}>
        <CopyIcon /> Copy
      </Button>
    </div>
  );
}

function AddHost() {
  const uid = useId();
  const [f, setF] = useState({ host: "", kind: "forgejo" as Kind, url: "", token: "", user: "", owners: "" });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const add = useAction(
    () =>
      api<{ message: string }>("/api/forges", {
        method: "POST",
        body: {
          host: f.host.trim(),
          kind: f.kind,
          url: f.url.trim() || undefined,
          token: f.token.trim() || undefined,
          user: f.user.trim() || undefined,
          owners: f.owners
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean),
        },
      }),
    (r) => {
      setF({ host: "", kind: f.kind, url: "", token: "", user: "", owners: "" });
      return r.message;
    },
  );
  const gh = f.kind === "github";
  return (
    <section className="rounded-lg border border-dashed p-5">
      <h2 className="flex items-center gap-2 font-heading text-heading">
        <PlusIcon className="size-4" /> Connect a host
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {gh
          ? "A GitHub Enterprise server the GitHub CLI is logged in to needs nothing. Add GitHub here only to choose which gh account Radar uses, for the whole host or some owners."
          : "Make an API token in the server (Settings → Applications) for the account Radar acts as, with read and write access to repositories and issues. Radar checks it before saving, and keeps it in its vault."}
      </p>
      <form
        className="mt-4 grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <label className="flex flex-col gap-1.5">
          <Label>Kind</Label>
          <select className="h-9 rounded-md border bg-background px-2 text-sm" value={f.kind} onChange={set("kind")}>
            <option value="forgejo">Forgejo</option>
            <option value="gitea">Gitea</option>
            <option value="github">GitHub (an account)</option>
          </select>
        </label>
        <label htmlFor={`${uid}-host`} className="flex flex-col gap-1.5">
          <Label>Host</Label>
          <Input
            id={`${uid}-host`}
            value={f.host}
            onChange={set("host")}
            placeholder={gh ? "github.com" : "git.home.lan (or git.home.lan:3000)"}
          />
        </label>
        {gh ? (
          <>
            <label htmlFor={`${uid}-user`} className="flex flex-col gap-1.5">
              <Label>gh account</Label>
              <Input id={`${uid}-user`} value={f.user} onChange={set("user")} placeholder="my-work-account" />
            </label>
            <label htmlFor={`${uid}-owners`} className="flex flex-col gap-1.5">
              <Label>Only for these owners</Label>
              <Input id={`${uid}-owners`} value={f.owners} onChange={set("owners")} placeholder="my-company (empty: every repo)" />
            </label>
          </>
        ) : (
          <>
            <label htmlFor={`${uid}-url`} className="flex flex-col gap-1.5">
              <Label>Web address, if not https://host</Label>
              <Input id={`${uid}-url`} value={f.url} onChange={set("url")} placeholder="http://git.home.lan:3000" />
            </label>
            <label htmlFor={`${uid}-token`} className="flex flex-col gap-1.5">
              <Label>API token</Label>
              <Input
                id={`${uid}-token`}
                type="password"
                autoComplete="off"
                value={f.token}
                onChange={set("token")}
                placeholder="paste it here"
              />
            </label>
          </>
        )}
        <div className="sm:col-span-2">
          <Button type="submit" size="sm" disabled={!f.host.trim() || (!gh && !f.token.trim()) || (gh && !f.user.trim()) || add.isPending}>
            {add.isPending ? "Connecting…" : "Test and connect"}
          </Button>
        </div>
      </form>
    </section>
  );
}
