// The inbox: everything waiting on you, one at a time. A list on the left; the item in front of you on the right, with
// its options, Radar's pick, and a box to answer in your own words or ask Radar about it first. The keys are the
// terminal inbox's (radar inbox --pane), so the two feel the same.
import {
  AlarmClockIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleHelpIcon,
  GitPullRequestIcon,
  InboxIcon,
  KeyboardIcon,
  MicIcon,
  SendIcon,
  SparklesIcon,
  StarIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Confirm } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Empty, Markdown, Skeleton } from "@/components/ui/misc";
import { Tip } from "@/components/ui/tooltip";
import { api, type InboxItem, type Kind, useAction, useApi } from "@/lib/api";
import { href, useRoute } from "@/lib/router";
import { ago, cn, plural } from "@/lib/utils";

const KIND: Record<Kind, { label: string; tab: string; tone: string }> = {
  ask: { label: "Decision", tab: "Decisions", tone: "text-primary" },
  review: { label: "Review", tab: "Reviews", tone: "text-info" },
  parked: { label: "Parked", tab: "Parked", tone: "text-warning" },
  outbox: { label: "Message", tab: "Messages", tone: "text-primary" },
  rule: { label: "Rule", tab: "Rules", tone: "text-muted-foreground" },
  flag: { label: "Flag", tab: "Flags", tone: "text-warning" },
  machine: { label: "Machine offline", tab: "Machines", tone: "text-warning" },
};
const FILTERS = ["all", "ask", "outbox", "review", "parked", "rule", "flag", "machine"] as const;
type Filter = (typeof FILTERS)[number];
const SNOOZE = [
  ["hour", "For an hour"],
  ["tomorrow", "Until tomorrow morning"],
  ["week", "Until next Monday"],
] as const;
/** When a snooze ends, the same rule the server uses (src/inbox/inbox.ts snoozeUntil): an hour from now, or 9:00 tomorrow
 * or next Monday, your time. */
function snoozeEnds(until: string): string {
  const d = new Date();
  if (until === "hour") return `until ${new Date(d.getTime() + 3_600_000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  const days = until === "tomorrow" ? 1 : (8 - d.getDay()) % 7 || 7;
  const m = new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, 9);
  return m.toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}
const SNOOZE_TIP =
  "Hides it from your inbox for an hour, until tomorrow at 9:00, or until next Monday at 9:00; then it comes back. Nothing else changes: it stays unanswered, and anything waiting on it keeps waiting.";
const keyOf = (it: InboxItem) => `${it.kind}:${it.id}`;
type Turn = { q: string; html: string | null; error?: string };
type Pending = { title: string; description?: string; confirm: string; destructive: boolean; run: () => void };

const SHORTCUTS: [string, string][] = [
  ["j k", "next / previous"],
  ["1–9", "pick an option"],
  ["r", "pick Radar's recommendation"],
  ["⏎", "answer with the option you picked"],
  ["a", "approve, accept or retry"],
  ["x", "dismiss, retire or cancel"],
  ["t", "answer in your own words"],
  ["c", "ask Radar about it"],
  ["s", "snooze"],
  ["o", "show the full context"],
  ["space", "select (then act on all selected)"],
  ["f", "next tab"],
  ["⌘K", "jump anywhere"],
];

export function Inbox() {
  const route = useRoute();
  const q = useApi<InboxItem[]>("/api/inbox");
  const all = q.data ?? [];
  const [filter, setFilter] = useState<Filter>("all");
  const [sel, setSel] = useState<string | null>(route.params.get("item"));
  const [selIndex, setSelIndex] = useState(0);
  const [choice, setChoice] = useState<Record<string, number>>({});
  const [marked, setMarked] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<"reply" | "ask" | "edit">("reply");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [threads, setThreads] = useState<Record<string, Turn[]>>({});
  const [ctxOpen, setCtxOpen] = useState(false);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [help, setHelp] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);

  const itemParam = route.params.get("item");
  useEffect(() => {
    if (itemParam) {
      setSel(itemParam);
      setFilter("all");
    }
  }, [itemParam]);

  const counts = useMemo(
    () =>
      Object.fromEntries(FILTERS.map((f) => [f, f === "all" ? all.length : all.filter((i) => i.kind === f).length])) as Record<
        Filter,
        number
      >,
    [all],
  );
  const items = filter === "all" ? all : all.filter((i) => i.kind === filter);
  let at = items.findIndex((i) => keyOf(i) === sel);
  if (at < 0) at = Math.min(selIndex, items.length - 1);
  const cur = at >= 0 ? items[at] : undefined;
  // Only a message waiting for the person's OK can be edited.
  useEffect(() => {
    if (mode === "edit" && !cur?.edit) setMode("reply");
  }, [cur, mode]);
  const k = cur ? keyOf(cur) : "";
  const picked = cur ? choice[k] : undefined;
  const markedItems = all.filter((i) => marked.has(keyOf(i)));

  // biome-ignore lint/correctness/useExhaustiveDependencies: k is the trigger: moving to another item closes its menus
  useEffect(() => {
    setCtxOpen(false);
    setSnoozeOpen(false);
  }, [k]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: k is the trigger: keep the newly selected item in view
  useEffect(() => {
    list.current?.querySelector("[data-sel=true]")?.scrollIntoView({ block: "nearest" });
  }, [k]);
  useEffect(() => {
    for (const m of marked)
      if (!all.some((i) => keyOf(i) === m))
        setMarked((s) => {
          const n = new Set(s);
          n.delete(m);
          return n;
        });
  }, [all, marked]);

  const act = useAction((b: { it: InboxItem; key?: string; reply?: string; edit?: string }) =>
    api<{ message: string }>("/api/inbox/act", {
      method: "POST",
      body: { kind: b.it.kind, id: b.it.id, key: b.key, reply: b.reply, edit: b.edit },
    }),
  );
  const snooze = useAction((b: { it: InboxItem; until: string }) =>
    api<{ message: string }>("/api/inbox/snooze", { method: "POST", body: { kind: b.it.kind, id: b.it.id, until: b.until } }),
  );
  const batch = useAction(
    async (b: { key: string; label: string }) => {
      const targets = markedItems.filter((i) => i.actions.some((a) => a.key === b.key));
      for (const it of targets) await api("/api/inbox/act", { method: "POST", body: { kind: it.kind, id: it.id, key: b.key } });
      setMarked(new Set());
      return targets.length;
    },
    (n, b) => `${b.label}: ${plural(n, "item")}`,
  );

  const select = (i: number) => {
    const it = items[Math.max(0, Math.min(items.length - 1, i))];
    if (it) {
      setSel(keyOf(it));
      setSelIndex(items.indexOf(it));
    }
  };
  const toggleMark = (key: string) =>
    setMarked((s) => {
      const n = new Set(s);
      n.has(key) ? n.delete(key) : n.add(key);
      return n;
    });
  const runAction = (it: InboxItem, a: { key: string; label: string; confirm: string | null }) => {
    if (!a.confirm) return act.mutate({ it, key: a.key });
    setPending({
      title: `${a.label}?`,
      description: a.confirm,
      confirm: a.label,
      destructive: a.key === "x",
      run: () => act.mutate({ it, key: a.key }),
    });
  };
  const answer = (it: InboxItem, i: number) => {
    setChoice((c) => {
      const n = { ...c };
      delete n[keyOf(it)];
      return n;
    });
    act.mutate({ it, key: String(i + 1) });
  };
  const focusComposer = (m: "reply" | "ask" | "edit") => {
    setMode(m);
    setTimeout(() => composer.current?.focus(), 0);
  };

  const draftKey = `${k}:${mode}`;
  // Editing starts from the message as it would go out.
  const draft = drafts[draftKey] ?? (mode === "edit" ? (cur?.edit?.text ?? "") : "");
  const send = async () => {
    if (!cur) return;
    const text = draft.trim();
    if (!text) return composer.current?.focus();
    setDrafts((d) => ({ ...d, [draftKey]: "" }));
    if (mode === "reply") return act.mutate({ it: cur, reply: text });
    if (mode === "edit") return act.mutate({ it: cur, edit: text });
    const key = k;
    setThreads((t) => ({ ...t, [key]: [...(t[key] ?? []), { q: text, html: null }] }));
    const settle = (patch: Partial<Turn>) =>
      setThreads((t) => ({ ...t, [key]: (t[key] ?? []).map((m, i, a) => (i === a.length - 1 ? { ...m, ...patch } : m)) }));
    try {
      const r = await api<{ html: string }>("/api/inbox/ask", { method: "POST", body: { kind: cur.kind, id: cur.id, question: text } });
      settle({ html: r.html });
    } catch (e) {
      settle({ html: "", error: (e as Error).message });
    }
  };
  const dictate = () => {
    const SR =
      (window as unknown as { SpeechRecognition?: new () => SpeechRec; webkitSpeechRecognition?: new () => SpeechRec }).SpeechRecognition ??
      (window as unknown as { webkitSpeechRecognition?: new () => SpeechRec }).webkitSpeechRecognition;
    if (!SR) return toast.error("This browser can't take dictation");
    const rec = new SR();
    rec.lang = navigator.language || "en-US";
    rec.onresult = (e) => setDrafts((d) => ({ ...d, [draftKey]: `${d[draftKey] ?? ""} ${e.results[0]?.[0]?.transcript ?? ""}`.trim() }));
    rec.onerror = (e) => toast.error(`Dictation: ${e.error}`);
    rec.start();
    toast("Listening…");
  };

  // Keys: the terminal inbox's. Ignored while typing or while a dialog or menu is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || pending) return;
      const el = document.activeElement;
      if (el && (["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || el.closest("[role=dialog],[role=menu]"))) {
        if (e.key === "Escape") (el as HTMLElement).blur();
        return;
      }
      const key = e.key;
      if (key === "j" || key === "ArrowDown") select(at + 1);
      else if (key === "k" || key === "ArrowUp") select(at - 1);
      else if (key === "?") setHelp((h) => !h);
      else if (key === "Escape") {
        setHelp(false);
        setMarked(new Set());
      } else if (key === "f") {
        const i = FILTERS.indexOf(filter);
        const next = [...FILTERS.slice(i + 1), ...FILTERS].find((f) => f === "all" || counts[f]);
        if (next) setFilter(next);
      } else if (!cur) return;
      else if (/^[1-9]$/.test(key) && cur.options?.[Number(key) - 1]) setChoice((c) => ({ ...c, [k]: Number(key) - 1 }));
      else if (key === "r" && cur.recommend != null) setChoice((c) => ({ ...c, [k]: cur.recommend as number }));
      else if (key === "Enter" && picked !== undefined) answer(cur, picked);
      else if (key === "t") focusComposer("reply");
      else if (key === "e" && cur.edit) focusComposer("edit");
      else if (key === "c") focusComposer("ask");
      else if (key === "s") setSnoozeOpen(true);
      else if (key === "o") setCtxOpen((o) => !o);
      else if (key === " ") {
        toggleMark(k);
        select(at + 1);
      } else if (key === "a" || key === "x" || key === "p" || key === "d" || key === "w") {
        if (markedItems.length) {
          const a = markedItems.flatMap((i) => i.actions).find((x) => x.key === key);
          if (a)
            setPending({
              title: `${a.label}: ${plural(markedItems.length, "item")}?`,
              confirm: a.label,
              destructive: key === "x",
              run: () => batch.mutate({ key, label: a.label }),
            });
        } else {
          const a = cur.actions.find((x) => x.key === key);
          if (a) runAction(cur, a);
        }
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (q.isLoading)
    return (
      <div className="grid gap-3">
        <Skeleton className="h-10 w-48" />
        <Skeleton className="h-[60vh]" />
      </div>
    );
  const oldest = all.length ? Math.min(...all.map((i) => i.since)) : null;
  const thread = threads[k] ?? [];
  const others = cur ? cur.actions.filter((a) => !/^\d$/.test(a.key) && a.key !== "r") : [];
  const batchActions = [
    ...new Map(
      markedItems
        .flatMap((i) => i.actions)
        .filter((a) => !/^\d$/.test(a.key))
        .map((a) => [a.key, a]),
    ).values(),
  ];

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-end gap-x-6 gap-y-3">
        <div>
          <h1 className="text-2xl">Inbox</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {all.length
              ? `${plural(all.length, "thing")} waiting on you${oldest ? ` · the oldest for ${ago(oldest)}` : ""}`
              : "Nothing waiting on you"}
          </p>
        </div>
        <div className="flex flex-wrap gap-0.5 rounded-lg border bg-card p-0.5">
          {FILTERS.filter((f) => f === "all" || counts[f]).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => {
                setFilter(f);
                setSel(null);
                setSelIndex(0);
              }}
              className={cn(
                "rounded-md px-3 py-1 text-sm text-muted-foreground transition-colors hover:text-foreground",
                filter === f && "bg-background text-heading shadow-xs",
              )}
            >
              {f === "all" ? "All" : KIND[f].tab}
              <span className="ml-1.5 font-mono text-[0.7rem] opacity-70">{counts[f]}</span>
            </button>
          ))}
        </div>
        <Button variant="ghost" size="sm" className="ml-auto text-muted-foreground" onClick={() => setHelp((h) => !h)}>
          <KeyboardIcon /> Shortcuts <Kbd>?</Kbd>
        </Button>
      </div>

      {help ? (
        <div className="mb-5 grid gap-x-6 gap-y-1.5 rounded-lg border bg-card p-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
          {SHORTCUTS.map(([key, what]) => (
            <div key={key} className="flex items-baseline gap-2.5">
              <Kbd className="min-w-10">{key}</Kbd>
              <span className="text-muted-foreground">{what}</span>
            </div>
          ))}
        </div>
      ) : null}

      {!all.length ? (
        <Empty icon={<InboxIcon />} title="Nothing needs you">
          Radar puts decisions, finished work to review and anything stuck here. This page updates on its own.
        </Empty>
      ) : (
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(280px,380px)_minmax(0,1fr)]">
          {/* the list */}
          <div className="flex min-w-0 flex-col gap-2 lg:sticky lg:top-6">
            {markedItems.length ? (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/50 bg-primary/5 px-3 py-2 text-sm">
                <span className="mr-auto">{plural(markedItems.length, "item")} selected</span>
                {batchActions.map((a) => (
                  <Button
                    key={a.key}
                    size="xs"
                    variant={a.key === "x" ? "outline" : "default"}
                    onClick={() =>
                      setPending({
                        title: `${a.key === "r" ? "Take Radar's recommendation on" : a.label}: ${plural(markedItems.length, "item")}?`,
                        confirm: a.key === "r" ? "Take them" : a.label,
                        destructive: a.key === "x",
                        run: () => batch.mutate({ key: a.key, label: a.label }),
                      })
                    }
                  >
                    {a.key === "r" ? "Take recommendations" : a.label}
                  </Button>
                ))}
                <Button size="xs" variant="ghost" onClick={() => setMarked(new Set())}>
                  Clear
                </Button>
              </div>
            ) : null}
            <div ref={list} className="max-h-[45vh] overflow-y-auto rounded-lg border bg-card lg:max-h-[calc(100vh-11rem)]">
              {items.map((it, i) => {
                const key = keyOf(it);
                const rec = it.options && it.recommend != null ? it.options[it.recommend] : undefined;
                const isSel = key === k;
                return (
                  <button
                    key={key}
                    type="button"
                    data-sel={isSel}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey) toggleMark(key);
                      else {
                        setSel(key);
                        setSelIndex(i);
                      }
                    }}
                    className={cn(
                      "group relative flex w-full flex-col gap-1 border-b border-l-2 border-l-transparent px-3.5 py-3 text-left transition-colors last:border-b-0 hover:bg-accent/60",
                      isSel && "border-l-primary bg-accent",
                      marked.has(key) && "bg-primary/10",
                    )}
                  >
                    <span className="flex items-center gap-2">
                      {marked.has(key) ? <CheckIcon className="size-3.5 text-primary" /> : null}
                      <span className={cn("font-mono text-[0.65rem] uppercase tracking-wider", KIND[it.kind].tone)}>
                        {KIND[it.kind].label}
                      </span>
                      <span className="ml-auto font-mono text-[0.7rem] text-muted-foreground">{ago(it.since)}</span>
                    </span>
                    <span className={cn("line-clamp-2 text-sm leading-snug", isSel ? "text-heading" : "text-foreground")}>{it.title}</span>
                    {rec ? (
                      <span className="flex items-center gap-1 truncate text-xs text-muted-foreground">
                        <StarIcon className="size-3 shrink-0 fill-primary text-primary" /> <span className="truncate">{rec.choice}</span>
                      </span>
                    ) : null}
                  </button>
                );
              })}
              {!items.length ? <div className="p-6 text-center text-sm text-muted-foreground">Nothing in this tab.</div> : null}
            </div>
            <p className="hidden px-1 text-xs text-muted-foreground lg:block">
              <Kbd>j</Kbd> <Kbd>k</Kbd> to move · <Kbd>space</Kbd> or ⌘-click to select several
            </p>
          </div>

          {/* the item in front of you */}
          {cur ? (
            <article
              key={k}
              className="flex min-w-0 flex-col gap-5 rounded-xl border bg-card p-5 shadow-xs animate-in fade-in-0 slide-in-from-right-1 md:p-7"
            >
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                <span className={cn("font-mono uppercase tracking-wider", KIND[cur.kind].tone)}>{KIND[cur.kind].label}</span>
                <span>waiting {ago(cur.since)}</span>
                {cur.ticket ? (
                  <a
                    className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                    href={href("ticket", cur.ticket)}
                  >
                    holding up {cur.ticket}
                  </a>
                ) : null}
                {cur.by ? <span>from {cur.by.replace(/^(human|agent):/, "")}</span> : null}
                <a
                  className="ml-auto font-mono text-muted-foreground hover:text-foreground"
                  href={
                    cur.kind === "review" || cur.kind === "parked"
                      ? href("ticket", cur.id)
                      : cur.kind === "machine"
                        ? href("machines")
                        : href("r", cur.kind === "flag" ? "event" : cur.kind, cur.id)
                  }
                >
                  {cur.kind === "machine" ? cur.id.split("@")[0] : cur.id}
                </a>
              </div>

              <div className="flex flex-col gap-2">
                <h2 className="text-xl leading-snug md:text-[1.4rem]">{cur.title}</h2>
                {cur.facts?.length || cur.links?.length ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {cur.links?.map((l) => (
                      <a
                        key={l.url}
                        href={l.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-md border border-primary/50 bg-primary/10 px-2 py-0.5 text-xs text-primary no-underline hover:bg-primary/15"
                      >
                        <GitPullRequestIcon className="size-3.5" />
                        {l.label}
                      </a>
                    ))}
                    {cur.facts?.map((f) => (
                      <Badge key={f}>{f}</Badge>
                    ))}
                  </div>
                ) : null}
                {cur.detailHtml ? (
                  <div className="max-w-[80ch] rounded-lg border bg-background px-5 py-4">
                    <Markdown html={cur.detailHtml} />
                  </div>
                ) : (cur.kind === "ask" ? cur.why : cur.detail) ? (
                  <p className="max-w-[72ch] whitespace-pre-wrap text-[0.95rem] text-foreground/90">
                    {cur.kind === "ask" ? cur.why : cur.detail}
                  </p>
                ) : null}
                {cur.notes ? (
                  <details className="max-w-[72ch] rounded-md border bg-background px-3 py-2 text-sm">
                    <summary className="cursor-pointer text-muted-foreground">The worker's notes for you</summary>
                    <p className="mt-2 whitespace-pre-wrap text-foreground/80">{cur.notes}</p>
                  </details>
                ) : null}
                {cur.refs?.length ? (
                  <div className="flex flex-wrap gap-1.5">
                    {cur.refs.map((r) => (
                      <code key={r} className="rounded-sm border bg-background px-1.5 py-0.5 font-mono text-[0.7rem] text-muted-foreground">
                        {r}
                      </code>
                    ))}
                  </div>
                ) : null}
              </div>

              {cur.options?.length ? (
                <div role="radiogroup" aria-label="Options" className="flex flex-col gap-2">
                  {cur.options.map((o, i) => {
                    const isRec = i === cur.recommend;
                    const isPicked = i === picked;
                    return (
                      // biome-ignore lint/a11y/useSemanticElements: a card-sized option in a radiogroup (the WAI-ARIA radio pattern); a native radio can't hold this content
                      <button
                        key={o.choice}
                        type="button"
                        role="radio"
                        aria-checked={isPicked}
                        onClick={() => setChoice((c) => ({ ...c, [k]: i }))}
                        onDoubleClick={() => answer(cur, i)}
                        className={cn(
                          "group flex w-full items-start gap-3.5 rounded-lg border bg-background px-4 py-3 text-left transition-all hover:border-muted-foreground/50",
                          isPicked && "border-primary bg-primary/[0.07] ring-1 ring-primary",
                        )}
                      >
                        <span
                          className={cn(
                            "mt-0.5 grid size-6 shrink-0 place-items-center rounded-full border font-mono text-xs text-muted-foreground transition-colors",
                            isRec && "border-primary/60 text-primary",
                            isPicked && "border-primary bg-primary text-primary-foreground",
                          )}
                        >
                          {isPicked ? <CheckIcon className="size-3.5" /> : i + 1}
                        </span>
                        <span className="flex min-w-0 flex-col gap-1">
                          <span className="flex flex-wrap items-center gap-2 text-[0.95rem] text-heading">
                            {o.choice}
                            {isRec ? (
                              <Badge variant="signal">
                                <SparklesIcon /> Radar's pick
                              </Badge>
                            ) : null}
                          </span>
                          {o.cost || o.risk ? (
                            <span className="flex flex-wrap gap-x-5 gap-y-0.5 text-[0.8rem] text-muted-foreground">
                              {o.cost ? (
                                <span>
                                  <span className="text-foreground/80">Cost</span> · {o.cost}
                                </span>
                              ) : null}
                              {o.risk ? (
                                <span>
                                  <span className="text-foreground/80">Risk</span> · {o.risk}
                                </span>
                              ) : null}
                            </span>
                          ) : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                {cur.options?.length ? (
                  picked !== undefined ? (
                    <Button onClick={() => answer(cur, picked)} disabled={act.isPending}>
                      Answer with option {picked + 1} <Kbd>⏎</Kbd>
                    </Button>
                  ) : cur.recommend != null ? (
                    <Button variant="outline" onClick={() => setChoice((c) => ({ ...c, [k]: cur.recommend as number }))}>
                      <StarIcon className="text-primary" /> Pick Radar's recommendation <Kbd>r</Kbd>
                    </Button>
                  ) : (
                    <span className="text-sm text-muted-foreground">Pick an option, or answer in your own words below.</span>
                  )
                ) : null}
                {others.map((a, i) => (
                  <Button
                    key={a.key}
                    variant={!cur.options?.length && i === 0 ? "default" : "outline"}
                    onClick={() => runAction(cur, a)}
                    disabled={act.isPending}
                    className={cn(a.key === "x" && "hover:border-destructive/60 hover:text-destructive")}
                  >
                    {a.label} <Kbd>{a.key}</Kbd>
                  </Button>
                ))}
                <DropdownMenu open={snoozeOpen} onOpenChange={setSnoozeOpen}>
                  <Tip label={SNOOZE_TIP} hidden={snoozeOpen}>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" className="ml-auto text-muted-foreground">
                        <AlarmClockIcon /> Snooze <Kbd>s</Kbd>
                      </Button>
                    </DropdownMenuTrigger>
                  </Tip>
                  <DropdownMenuContent align="end" className="w-72">
                    <DropdownMenuLabel>Hide it, and bring it back…</DropdownMenuLabel>
                    {SNOOZE.map(([until, label], i) => (
                      <DropdownMenuItem key={until} onSelect={() => snooze.mutate({ it: cur, until })}>
                        <span className="flex flex-col">
                          <span>{label}</span>
                          <span className="text-xs text-muted-foreground">{snoozeEnds(until)}</span>
                        </span>
                        <Kbd className="ml-auto">{i + 1}</Kbd>
                      </DropdownMenuItem>
                    ))}
                    <p className="border-t px-2 pt-2 pb-1.5 mt-1 text-xs text-muted-foreground">
                      It stays unanswered while it's hidden; anything waiting on it keeps waiting.
                    </p>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              {thread.length ? (
                <div className="flex flex-col gap-3">
                  {thread.map((m, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: an append-only conversation with no ids, where the same question can come twice
                    <div key={`${i}-${m.q}`} className="flex flex-col gap-2">
                      <div className="max-w-[85%] self-end rounded-lg rounded-br-sm bg-secondary px-3.5 py-2 text-sm">{m.q}</div>
                      <div className="flex gap-2.5">
                        <img src="/logo.svg" alt="" className="mt-0.5 size-5 shrink-0" />
                        {m.html === null ? (
                          <span className="flex items-center gap-2 text-sm text-muted-foreground">
                            <span className="size-1.5 animate-ping rounded-full bg-primary" /> Radar is looking into it…
                          </span>
                        ) : m.error ? (
                          <span className="text-sm text-destructive">{m.error}</span>
                        ) : (
                          <Markdown html={m.html} className="min-w-0" />
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="flex flex-col gap-2 border-t pt-4">
                <div className="flex gap-4 text-sm">
                  {([...(cur.edit ? (["edit"] as const) : []), "reply", "ask"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => focusComposer(m)}
                      className={cn(
                        "flex items-center gap-1.5 border-b-2 border-transparent pb-1 text-muted-foreground transition-colors hover:text-foreground",
                        mode === m && "border-primary text-heading",
                      )}
                    >
                      {m === "edit" ? (
                        "Edit and send"
                      ) : m === "reply" ? (
                        cur.kind === "ask" ? (
                          "Answer in your own words"
                        ) : cur.kind === "outbox" ? (
                          "Send back with a note"
                        ) : (
                          "Reply"
                        )
                      ) : (
                        <>
                          <SparklesIcon className="size-3.5" /> Ask Radar about this
                        </>
                      )}
                      <Kbd>{m === "edit" ? "e" : m === "reply" ? "t" : "c"}</Kbd>
                    </button>
                  ))}
                </div>
                <div className="relative">
                  <Textarea
                    ref={composer}
                    rows={mode === "edit" ? 8 : 2}
                    value={draft}
                    onChange={(e) => setDrafts((d) => ({ ...d, [draftKey]: e.target.value }))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                        e.preventDefault();
                        send();
                      }
                    }}
                    placeholder={
                      mode === "ask"
                        ? "Why this option? What breaks if we wait? What would you do?"
                        : mode === "edit"
                          ? `${cur.edit?.prompt ?? "Edit it"}…`
                          : `${cur.replyPrompt}…`
                    }
                    className="min-h-16 resize-none pr-11 text-[0.95rem]"
                  />
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    className="absolute top-1.5 right-1.5 text-muted-foreground"
                    onClick={dictate}
                    title="Dictate"
                  >
                    <MicIcon />
                  </Button>
                </div>
                <div className="flex items-center justify-end gap-2 text-xs text-muted-foreground">
                  <span>
                    <Kbd>⌘</Kbd> <Kbd>⏎</Kbd> to send
                  </span>
                  <Button size="sm" variant={mode === "ask" ? "secondary" : "default"} onClick={send} disabled={!draft.trim()}>
                    {mode === "ask" ? <CircleHelpIcon /> : <SendIcon />}{" "}
                    {mode === "edit"
                      ? "Send your version"
                      : mode === "reply"
                        ? cur.kind === "ask"
                          ? "Send answer"
                          : cur.kind === "outbox"
                            ? "Send back"
                            : "Send"
                        : "Ask"}
                  </Button>
                </div>
              </div>

              <Context item={cur} open={ctxOpen} onToggle={() => setCtxOpen((o) => !o)} />
            </article>
          ) : (
            <Empty title="Nothing here">Try another tab.</Empty>
          )}
        </div>
      )}

      <Confirm
        open={pending !== null}
        onOpenChange={(o) => !o && setPending(null)}
        title={pending?.title ?? ""}
        description={pending?.description}
        confirm={pending?.confirm}
        destructive={pending?.destructive}
        onConfirm={() => {
          pending?.run();
          setPending(null);
        }}
      />
    </div>
  );
}

function Context({ item, open, onToggle }: { item: InboxItem; open: boolean; onToggle: () => void }) {
  const ctx = useApi<{ html: string }>(open ? `/api/inbox/context?kind=${item.kind}&id=${encodeURIComponent(item.id)}` : null);
  return (
    <div className="rounded-lg border bg-background">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center gap-2 px-4 py-2.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ChevronDownIcon className={cn("size-4 transition-transform", !open && "-rotate-90")} />
        Full context: brief, handoff, recent commits, history
        <Kbd className="ml-auto">o</Kbd>
      </button>
      {open ? (
        <div className="max-h-[60vh] overflow-auto border-t px-4 py-3">
          {ctx.isLoading ? <Skeleton className="h-24" /> : <Markdown html={ctx.data?.html} />}
        </div>
      ) : null}
    </div>
  );
}

type SpeechRec = {
  lang: string;
  start(): void;
  onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onerror: (e: { error: string }) => void;
};
