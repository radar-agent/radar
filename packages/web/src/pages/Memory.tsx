import { BookOpenIcon, PencilIcon, PlusIcon, SearchIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Empty, Markdown, PageHeader, Skeleton } from "@/components/ui/misc";
import { type Belief, type Hit, type Note, R, useApi } from "@/lib/api";
import { href, navigate, refHref } from "@/lib/router";
import { cn, when } from "@/lib/utils";

export function Memory({ q }: { q: string }) {
  const [text, setText] = useState(q);
  useEffect(() => {
    setText(q);
  }, [q]);
  const hits = useApi<Hit[]>(q ? `/api/search?q=${encodeURIComponent(q)}&limit=40` : null);
  const notes = useApi<Note[]>(q ? null : R("note"));
  const byKind: Record<string, Note[]> = {};
  for (const n of notes.data ?? []) (byKind[n.kind] ||= []).push(n);
  return (
    <>
      <PageHeader
        title="Memory"
        sub="What Radar knows: notes and the beliefs on them, decisions, meetings, sources. Every agent starts with what's relevant."
      >
        <Button asChild variant="outline">
          <a href="#/new/note">
            <PlusIcon /> New note
          </a>
        </Button>
      </PageHeader>
      <form
        className="relative mb-6"
        onSubmit={(e) => {
          e.preventDefault();
          navigate(`/memory?q=${encodeURIComponent(text.trim())}`);
        }}
      >
        <SearchIcon className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Search everything Radar knows…"
          className="h-11 pl-9 text-base"
        />
      </form>
      {q ? (
        hits.isLoading ? (
          <Skeleton className="h-60" />
        ) : hits.data?.length ? (
          <div className="flex flex-col divide-y rounded-lg border bg-card">
            {hits.data.map((x) => (
              <a
                key={x.ref}
                href={refHref(x.ref)}
                className="flex flex-col gap-1 px-4 py-3 text-foreground no-underline transition-colors hover:bg-accent/60"
              >
                <span className="flex items-center gap-2">
                  <Badge>{x.kind}</Badge>
                  <span className="font-medium text-heading">{x.title}</span>
                </span>
                <span className="line-clamp-2 text-sm text-muted-foreground">{x.snippet.replace(/\s+/g, " ")}</span>
              </a>
            ))}
          </div>
        ) : (
          <Empty icon={<SearchIcon />} title="Nothing found">
            Try fewer or different words.
          </Empty>
        )
      ) : notes.isLoading ? (
        <Skeleton className="h-60" />
      ) : Object.keys(byKind).length ? (
        <div className="flex flex-col gap-6">
          {Object.entries(byKind).map(([kind, list]) => (
            <section key={kind}>
              <h2 className="mb-2 text-sm capitalize">
                {kind} <span className="font-mono text-xs text-muted-foreground">{list.length}</span>
              </h2>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {list.map((n) => (
                  <a
                    key={n.id}
                    href={href("note", n.id)}
                    className="rounded-md border bg-card px-3 py-2.5 text-sm text-foreground no-underline transition-colors hover:border-ring/60"
                  >
                    <div className="line-clamp-2 text-heading">{n.title}</div>
                    <div className="mt-1 font-mono text-[0.68rem] text-muted-foreground">{n.id}</div>
                  </a>
                ))}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <Empty icon={<BookOpenIcon />} title="No notes yet">
          Talk with Radar (radar) or run radar meet, and it starts keeping what it learns.
        </Empty>
      )}
    </>
  );
}

export function NotePage({ id }: { id: string }) {
  const n = useApi<Note>(R("note", id));
  const beliefs = useApi<Belief[]>(`${R("belief")}?note=${encodeURIComponent(id)}`);
  const staleQ = useApi<Belief[]>(`${R("belief")}?stale=true`);
  if (n.isLoading || !n.data) return <Skeleton className="h-[50vh]" />;
  const stale = new Set((staleQ.data ?? []).map((b) => b.id));
  const B = (beliefs.data ?? []).slice().sort((a, b) => a.recorded_at - b.recorded_at);
  return (
    <>
      <PageHeader eyebrow={`${n.data.kind} · ${n.data.status}`} title={n.data.title}>
        <Button asChild variant="ghost" size="sm">
          <a href={`#/r/note/${encodeURIComponent(id)}/edit`}>
            <PencilIcon /> Edit
          </a>
        </Button>
      </PageHeader>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_260px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Card>
            <CardContent>
              <CardTitle className="mb-3">Beliefs · {B.filter((b) => !b.valid_until).length} current</CardTitle>
              {B.length ? (
                <div className="flex flex-col divide-y">
                  {B.map((b) => (
                    <div key={b.id} className={cn("flex flex-col gap-1 py-2.5", b.valid_until && "opacity-55")}>
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <Badge>{b.basis}</Badge>
                        {b.valid_until ? <Badge>{b.superseded_by ? `superseded by ${b.superseded_by}` : "no longer holds"}</Badge> : null}
                        {stale.has(b.id) ? <Badge variant="warning">rests on something that changed</Badge> : null}
                        <span className="text-muted-foreground">as of {new Date(b.valid_from).toLocaleDateString()}</span>
                      </div>
                      <div className={cn("text-sm", stale.has(b.id) && "underline decoration-warning decoration-wavy")}>{b.claim}</div>
                      <div className="text-xs text-muted-foreground">evidence: {b.evidence.join(", ")}</div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">None yet.</p>
              )}
            </CardContent>
          </Card>
          {n.data._html?.body ? (
            <Card>
              <CardContent>
                <Markdown html={n.data._html.body} />
              </CardContent>
            </Card>
          ) : null}
        </div>
        <Card>
          <CardContent className="flex flex-col gap-2 text-sm">
            {n.data.links.length ? (
              <>
                <CardTitle>Links</CardTitle>
                {n.data.links.map((l) => (
                  <div key={l} className="break-all text-xs">
                    {l}
                  </div>
                ))}
              </>
            ) : null}
            <p className="text-xs text-muted-foreground">Updated {when(n.data.updated_at)}</p>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
