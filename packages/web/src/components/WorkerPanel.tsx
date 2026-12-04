// A worker, in one place: what it runs on (harness, connection, model, effort), where (this machine or a worker
// machine), its run, its context against its window, its last step, its PR; its live stream as the hub receives it
// (radar peek); and a box that messages it directly, read after its current step (radar tell). The ticket page shows
// it inline (WorkerLive); a stream's page and the agent network open it from the side (WorkerSidePanel).
import { useQuery } from "@tanstack/react-query";
import { ArrowDownIcon, GitPullRequestIcon, LaptopIcon, SendIcon, ServerIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ContextBar, contextSegments, SidePanel } from "@/components/fleet/bits";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { Tip } from "@/components/ui/tooltip";
import { api, useAction } from "@/lib/api";
import { dayClock, fmtDur, fmtPct, pct, pressureVar } from "@/lib/fleet";
import { fmtTokens } from "@/lib/graph";
import { href } from "@/lib/router";
import { agoText, cn } from "@/lib/utils";

export type ToldMsg = { id: number; text: string; from: string; at: number; delivered_at: number | null };
/** /api/workers/<id>/panel (src/ui/fleet.ts workerView): radar peek, with the rest spelled out. */
export type WorkerView = {
  ticket: string;
  title: string;
  running: boolean;
  status: string;
  epoch: number;
  startedAt: number | null;
  route: string | null;
  machine: string | null;
  steps: string[];
  output: string[];
  told: ToldMsg[];
  config: { harness: string; connection: string | null; model: string | null; effort: string | null } | null;
  machineOnline: boolean | null;
  context: { tokens: number; window: number | null; at: number; live: boolean } | null;
  lastStep: { what: string; kind: string; at: number } | null;
  pr: { key: string; number: number; url: string; state: string; rounds: number } | null;
};

const POLL_MS = 3000;
/** Who sent a message: Radar (the lead, however its command was signed), or the person by name. */
const fromWhom = (actor: string) =>
  actor === "agent:lead" || / via lead$/.test(actor) ? "Radar" : actor.replace(/^human:/, "").replace(/^agent:/, "");
const LINES = 80;

/** The worker's view, refetched every few seconds while it's on screen and running: its output grows without an event,
 *  so the page's live stream (which follows the event log) can't be what refreshes it. One query per worker, shared. */
export function useWorkerView(id: string | null) {
  const path = id ? `/api/workers/${encodeURIComponent(id)}/panel?lines=${LINES}` : null;
  return useQuery<WorkerView>({
    queryKey: [path],
    queryFn: () => api<WorkerView>(path as string),
    enabled: path !== null,
    refetchInterval: (q) => (q.state.data && !q.state.data.running ? false : POLL_MS),
  });
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline gap-3 py-1">
      <dt className="w-20 shrink-0 text-xs text-muted-foreground">{k}</dt>
      <dd className="min-w-0 flex-1 text-sm">{children}</dd>
    </div>
  );
}

/** Where it runs and on what: the configuration in its four parts, the machine, the run, context, last step, PR. */
export function WorkerDetails({ v }: { v: WorkerView }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  const remote = v.machine !== null && v.machine !== "local";
  const c = v.context;
  const p = c?.window ? pct(c.tokens, c.window) : null;
  return (
    <dl className="flex flex-col divide-y">
      <Row k="Runs on">
        {v.config ? (
          <span className="flex flex-wrap items-center gap-1">
            {(
              [
                ["harness", v.config.harness],
                ["connection", v.config.connection],
                ["model", v.config.model],
                ["effort", v.config.effort],
              ] as const
            ).map(([k, x]) => (
              <Tip key={k} label={x ? `${k[0]?.toUpperCase()}${k.slice(1)}` : `No ${k} set: the harness's default`}>
                <Badge className={cn("font-mono", !x && "text-muted-foreground")}>{x ?? `default ${k}`}</Badge>
              </Tip>
            ))}
          </span>
        ) : (
          <span className="font-mono text-xs">{v.route ?? "—"}</span>
        )}
      </Row>
      <Row k="Machine">
        <span className={cn("inline-flex items-center gap-1.5", remote && "font-medium text-heading")}>
          {remote ? <ServerIcon className="size-3.5" /> : <LaptopIcon className="size-3.5" />}
          {remote ? (
            <a href="#/machines" className="font-mono">
              {v.machine}
            </a>
          ) : (
            "this machine (the hub)"
          )}
          {remote ? <Badge variant="outline">worker machine</Badge> : null}
          {v.machineOnline === false ? <Badge variant="destructive">not heard from</Badge> : null}
        </span>
      </Row>
      <Row k="Run">
        <span className="font-mono text-xs">epoch {v.epoch}</span>
        {v.startedAt ? (
          <span className="text-xs text-muted-foreground">
            {" "}
            · started {dayClock(v.startedAt)}
            {v.running ? `, ${fmtDur(now - v.startedAt)} ago` : ""}
          </span>
        ) : null}
        {!v.running ? <Badge className="ml-1.5">{v.status.replace("_", " ")}</Badge> : null}
      </Row>
      <Row k="Context">
        {c ? (
          <div className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between gap-2 font-mono text-xs">
              <span>
                <span className="text-heading">{c.tokens.toLocaleString()}</span>
                {c.window ? ` of ${fmtTokens(c.window)}` : ""}
              </span>
              <span style={{ color: p !== null ? pressureVar(p) : undefined }}>{fmtPct(p)}</span>
            </div>
            <ContextBar segments={contextSegments(c.tokens, c.window)} window={c.window} />
            <span className="text-[0.7rem] text-muted-foreground">
              {c.live ? `live from its stream, updated ${agoText(c.at)}` : `at its last recorded request, ${dayClock(c.at)}`}
            </span>
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">Not reported yet: its harness gives it at the first request.</span>
        )}
      </Row>
      <Row k="Last step">
        {v.lastStep ? (
          <span className="flex min-w-0 items-baseline gap-2">
            <span
              className={cn("min-w-0 truncate font-mono text-xs", v.lastStep.kind === "refused" && "text-destructive")}
              title={v.lastStep.what}
            >
              {v.lastStep.kind === "refused" ? "(refused) " : ""}
              {v.lastStep.what}
            </span>
            <span className="shrink-0 text-[0.7rem] text-muted-foreground">{agoText(v.lastStep.at)}</span>
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">None yet</span>
        )}
      </Row>
      {v.pr ? (
        <Row k="PR">
          <a href={v.pr.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1">
            <GitPullRequestIcon className="size-3.5" />#{v.pr.number}
          </a>
          <span className="text-xs text-muted-foreground">
            {" "}
            · {v.pr.state.toLowerCase()} · {v.pr.rounds ? `${v.pr.rounds} round${v.pr.rounds > 1 ? "s" : ""} run` : "no rounds yet"}
          </span>
        </Row>
      ) : null}
    </dl>
  );
}

/** The output, newest at the bottom; it follows new lines unless the person has scrolled up to read, and then offers a
 *  way back down. */
export function WorkerOutput({ v, className }: { v: WorkerView | undefined; className?: string }) {
  const out = useRef<HTMLPreElement>(null);
  const stuck = useRef(true);
  const [behind, setBehind] = useState(false);
  const text = v?.output.join("\n") ?? "";
  useLayoutEffect(() => {
    const el = out.current;
    if (!el) return;
    if (stuck.current) el.scrollTop = el.scrollHeight;
    else if (text) setBehind(true);
  }, [text]);
  return (
    <div className="relative min-h-0">
      <pre
        ref={out}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must be focusable for keyboard users to scroll it
        tabIndex={0}
        role="document"
        aria-label={v ? `${v.ticket}'s output` : "output"}
        onScroll={(e) => {
          const el = e.currentTarget;
          stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          if (stuck.current) setBehind(false);
        }}
        className={cn(
          "overflow-y-auto rounded-md border bg-muted/40 p-2.5 font-mono text-[0.7rem] leading-5 break-words whitespace-pre-wrap outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
          className,
        )}
      >
        {v ? text || (v.running ? "Starting… nothing streamed yet." : "Nothing kept from its last run.") : "Loading…"}
      </pre>
      {behind ? (
        <Button
          size="xs"
          variant="secondary"
          className="absolute right-3 bottom-2 shadow"
          onClick={() => {
            const el = out.current;
            if (el) {
              el.scrollTop = el.scrollHeight;
              stuck.current = true;
              setBehind(false);
            }
          }}
        >
          <ArrowDownIcon /> Newest
        </Button>
      ) : null}
    </div>
  );
}

/** What the person (or Radar) told this worker, newest last, each marked read or on its way. */
export function ToldList({ v, max = 10 }: { v: WorkerView | undefined; max?: number }) {
  const told = (v?.told ?? []).slice(-max);
  if (!told.length) return null;
  return (
    <ul className="flex flex-col gap-1 text-xs">
      {told.map((m) => (
        <li key={m.id} className="flex items-start gap-2">
          <Badge variant={m.delivered_at ? "signal" : "warning"} className="shrink-0">
            {m.delivered_at ? "read" : "on its way"}
          </Badge>
          <span className="min-w-0 flex-1 break-words">{m.text}</span>
          <span className="shrink-0 text-[0.65rem] text-muted-foreground">
            {fromWhom(m.from)} · {agoText(m.at)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The box that talks to the worker directly. Enter sends, Shift+Enter is a new line. Sent through radar tell's
 *  endpoint; the worker reads it after its current step, without starting over. */
export function TellBox({ id, autoFocus, className }: { id: string; autoFocus?: boolean; className?: string }) {
  const [text, setText] = useState("");
  const fieldId = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  const send = useAction(() =>
    api<{ message: string }>(`/api/workers/${encodeURIComponent(id)}/tell`, { method: "POST", body: { text: text.trim() } }),
  );
  // Not on a touch screen: the keyboard would cover the stream the person opened the panel to read.
  useEffect(() => {
    if (autoFocus && window.matchMedia("(pointer: fine)").matches) ref.current?.focus({ preventScroll: true });
  }, [autoFocus]);
  const submit = () => {
    if (text.trim() && !send.isPending) send.mutate(undefined, { onSuccess: () => setText("") });
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };
  return (
    <form
      className={cn("flex flex-col gap-1.5", className)}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label htmlFor={fieldId} className="text-xs text-muted-foreground">
        Message <span className="font-mono text-heading">{id}</span>'s worker directly: it reads this after its current step.
      </label>
      <div className="flex items-end gap-2">
        <Textarea
          id={fieldId}
          ref={ref}
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          className="min-h-0 resize-none"
          placeholder="A correction, a constraint, where to look…"
        />
        <Button type="submit" disabled={!text.trim() || send.isPending} aria-label={`Send to ${id}'s worker`}>
          <SendIcon /> Send
        </Button>
      </div>
      <span className="text-[0.7rem] text-muted-foreground">Enter sends · Shift+Enter for a new line</span>
    </form>
  );
}

/** Everything, inline (the ticket page). */
export function WorkerPanel({ id, outputClass = "max-h-80" }: { id: string; outputClass?: string }) {
  const q = useWorkerView(id);
  const v = q.data;
  if (!v) return null;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <WorkerDetails v={v} />
      <WorkerOutput v={v} className={outputClass} />
      <ToldList v={v} />
      {v.running ? <TellBox id={id} /> : null}
    </div>
  );
}

/** The same, from the right edge: the details and stream scroll, the message box stays at the bottom. Esc closes. */
export function WorkerSidePanel({
  ticket,
  onClose,
  children,
}: {
  ticket: string | null;
  onClose: () => void /** More below the stream (the ticket's events). */;
  children?: ReactNode;
}) {
  // Keep the last ticket while the panel slides shut.
  const [shown, setShown] = useState(ticket);
  useEffect(() => {
    if (ticket) setShown(ticket);
  }, [ticket]);
  const q = useWorkerView(ticket ? shown : null);
  const v = q.data;
  return (
    <SidePanel
      open={Boolean(ticket)}
      onClose={onClose}
      title={
        <span className="flex min-w-0 items-center gap-2">
          {v?.running ? <span className="size-2 shrink-0 animate-pulse rounded-full bg-primary" /> : null}
          <span className="truncate">{v?.title ?? shown}</span>
        </span>
      }
      sub={
        shown ? (
          <span className="flex flex-wrap items-center gap-x-2">
            <a href={href("ticket", shown)} className="font-mono">
              {shown}
            </a>
            {v ? (
              <span>
                {v.running ? "running" : v.status.replace("_", " ")}
                {v.machine && v.machine !== "local" ? ` on ${v.machine}` : ""}
              </span>
            ) : null}
          </span>
        ) : null
      }
      footer={
        v?.running && shown ? (
          <TellBox id={shown} autoFocus />
        ) : v ? (
          <p className="text-xs text-muted-foreground">
            Not running: a message for its next run goes in its brief or a note on the ticket.
          </p>
        ) : null
      }
    >
      {v ? (
        <div className="flex flex-col gap-4">
          <WorkerDetails v={v} />
          <div className="flex flex-col gap-2">
            <h3 className="plot-label flex items-center gap-1.5 text-muted-foreground">
              {v.running ? (
                <>
                  <span className="size-1.5 animate-pulse rounded-full bg-primary" />
                  Live, as the hub receives it
                </>
              ) : (
                "Its last run's output"
              )}
            </h3>
            <WorkerOutput v={v} className="h-[22rem] max-h-[50vh]" />
            <ToldList v={v} />
          </div>
          {children}
        </div>
      ) : q.isError ? (
        <p className="text-sm text-destructive">{(q.error as Error).message}</p>
      ) : (
        <p className="text-sm text-muted-foreground">Loading…</p>
      )}
    </SidePanel>
  );
}
