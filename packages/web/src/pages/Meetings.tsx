import { CalendarClockIcon, FileTextIcon, UploadIcon } from "lucide-react";
import { useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Empty, PageHeader, Skeleton } from "@/components/ui/misc";
import { Tip } from "@/components/ui/tooltip";
import { api, type Commitment, type Meeting, qs, R, uploadFiles, useAction, useApi } from "@/lib/api";
import { href } from "@/lib/router";
import { ago, cn, plural } from "@/lib/utils";

const ACCEPT = ".txt,.md,.markdown,.vtt,.srt,.docx,.pdf";
const DAY = 86_400_000;

function dueLabel(due: number | null): { text: string; tone: "warning" | "destructive" | "outline" } | null {
  if (due === null) return null;
  const now = Date.now();
  const text = new Date(due).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  if (now >= due + DAY) return { text: `overdue · ${text}`, tone: "destructive" };
  if (due - now < 2 * DAY) return { text: `due ${text}`, tone: "warning" };
  return { text: `by ${text}`, tone: "outline" };
}

function CommitmentRow({ c, meetings }: { c: Commitment; meetings: Map<string, Meeting> }) {
  const done = useAction(
    (v: boolean) => api(R("commitments", c.id), { method: "PATCH", body: { status: v ? "done" : "open" } }),
    (_, v) => (v ? "Marked done" : "Reopened"),
  );
  const due = dueLabel(c.due_at);
  const m = c.source ? meetings.get(c.source) : undefined;
  return (
    <li className="flex items-start gap-3 py-2.5">
      <Checkbox className="mt-0.5" checked={c.status === "done"} onCheckedChange={(v) => done.mutate(v === true)} aria-label="Done" />
      <div className="min-w-0 flex-1">
        <div className={cn("text-sm", c.status === "done" && "text-muted-foreground line-through")}>{c.text}</div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          {!c.mine ? <span>{c.owner}</span> : null}
          {m ? (
            <Tip label={c.quote ? `“${c.quote}”` : m.title}>
              <a href={href("r", "source", m.id)} className="truncate text-muted-foreground">
                {m.title}
              </a>
            </Tip>
          ) : null}
        </div>
      </div>
      {due ? <Badge variant={due.tone}>{due.text}</Badge> : null}
    </li>
  );
}

function Dropzone() {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const send = useAction(
    (files: File[]) => uploadFiles(files),
    (r: string[]) => r.join(" "),
  );
  const take = (list: FileList | null) => list?.length && send.mutate([...list]);
  return (
    <button
      type="button"
      onClick={() => input.current?.click()}
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        take(e.dataTransfer.files);
      }}
      className={cn(
        "flex w-full flex-col items-center gap-1.5 rounded-lg border border-dashed px-6 py-8 text-center transition-colors hover:border-ring/60",
        over && "border-primary bg-primary/5",
      )}
    >
      <UploadIcon className="size-6 text-muted-foreground" />
      <span className="font-heading text-heading">{send.isPending ? "Sending…" : "Drop meeting notes or a transcript"}</span>
      <span className="max-w-md text-sm text-muted-foreground">
        Text, Markdown, captions (.vtt, .srt), Word or PDF. Radar reads it within a minute or two and keeps what was promised, decided and
        learned, each linked to the line it came from.
      </span>
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        multiple
        className="hidden"
        onChange={(e) => {
          take(e.target.files);
          e.target.value = "";
        }}
      />
    </button>
  );
}

export function Meetings() {
  const open = useApi<Commitment[]>(`${R("commitments")}${qs({ status: "open" })}`);
  const meetings = useApi<Meeting[]>(`${R("sources")}${qs({ kind: "meeting" })}`);
  const byId = new Map((meetings.data ?? []).map((m) => [m.id, m]));
  const mine = (open.data ?? []).filter((c) => c.mine);
  const theirs = (open.data ?? []).filter((c) => !c.mine);
  return (
    <>
      <PageHeader
        title="Meetings"
        sub="What was promised, by whom and by when, from every meeting Radar has read. Radar reminds you before a commitment comes due."
      />
      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <div className="flex flex-col gap-6">
          <section>
            <h2 className="mb-1 text-base">Yours</h2>
            {open.isLoading ? (
              <Skeleton className="h-24" />
            ) : mine.length ? (
              <ul className="divide-y">
                {mine.map((c) => (
                  <CommitmentRow key={c.id} c={c} meetings={byId} />
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">Nothing open that you promised.</p>
            )}
          </section>
          <section>
            <h2 className="mb-1 text-base">Others'</h2>
            {open.isLoading ? (
              <Skeleton className="h-24" />
            ) : theirs.length ? (
              <ul className="divide-y">
                {theirs.map((c) => (
                  <CommitmentRow key={c.id} c={c} meetings={byId} />
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">Nothing open that others promised.</p>
            )}
          </section>
        </div>
        <aside className="flex flex-col gap-4">
          <Dropzone />
          <h2 className="text-base">Read so far</h2>
          {meetings.isLoading ? (
            <Skeleton className="h-40" />
          ) : meetings.data?.length ? (
            <ul className="flex flex-col gap-2">
              {meetings.data.slice(0, 30).map((m) => {
                const x = m.meta.extracted;
                return (
                  <li key={m.id} className="rounded-md border bg-card px-3 py-2">
                    <a href={href("r", "source", m.id)} className="flex items-center gap-2 text-sm text-heading">
                      <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate">{m.title}</span>
                    </a>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      {m.meta.date ?? `added ${ago(m.created_at)} ago`}
                      {x
                        ? ` · ${plural(x.commitments, "commitment")}, ${plural(x.decisions, "decision")}`
                        : m.extract_error
                          ? " · couldn't read it"
                          : " · reading…"}
                    </div>
                    {m.meta.summary ? <p className="mt-1 line-clamp-3 text-xs">{m.meta.summary}</p> : null}
                  </li>
                );
              })}
            </ul>
          ) : (
            <Empty icon={<CalendarClockIcon />} title="No meetings yet">
              Drop one above, run <code>radar ingest &lt;file&gt;</code>, or save files to the drop folder in Radar's home.
            </Empty>
          )}
        </aside>
      </div>
    </>
  );
}
