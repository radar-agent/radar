// <Annotated src="home.webp" alt="…" notes={[{ x: 12, y: 30, title: "…", body: "…" }]} />: a screenshot of the web UI
// (from /screenshots/) with numbered spots; hover, focus or tap a number to read what that part of the screen does.
// x and y are percentages of the image's width and height. The notes are also listed under the image, so they read
// without a pointer, and the page's Markdown for agents is the image and the numbered list (annotatedMarkdown).
// Write notes as plain literals (numbers, "double-quoted" strings): toAgentMarkdown reads them from the MDX.
import { asMarkdown } from "fumadocs-core/server";
import { type KeyboardEvent, useId, useState } from "react";
import { cn } from "@/lib/cn";
import { type AnnotatedNote, annotatedMarkdown } from "@/lib/explainers";

function AnnotatedView({ src, alt, caption, notes }: { src: string; alt: string; caption?: string; notes: AnnotatedNote[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const [pinned, setPinned] = useState(false);
  const id = useId();
  const close = () => {
    setOpen(null);
    setPinned(false);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };

  return (
    <figure className="not-prose my-6" onKeyDown={onKey}>
      <div className="overflow-hidden rounded-xl border border-fd-border bg-[#0f1110] shadow-xl shadow-black/20">
        <div className="flex items-center gap-1.5 border-b border-white/10 px-3 py-2">
          <span className="size-2 rounded-full bg-white/15" />
          <span className="size-2 rounded-full bg-white/15" />
          <span className="size-2 rounded-full bg-white/15" />
          <span className="plot-label ml-2 text-[#6b7771]">
            {notes.length} {notes.length === 1 ? "spot" : "spots"}: hover or tap a number
          </span>
        </div>
        <div className="relative">
          <img src={`/screenshots/${src}`} alt={alt} className="block w-full" loading="lazy" />
          {notes.map((n, i) => {
            const active = open === i;
            const right = n.x > 60;
            const below = n.y < 35;
            return (
              <div key={`${n.x}-${n.y}-${n.title}`} className="absolute" style={{ left: `${n.x}%`, top: `${n.y}%` }}>
                <button
                  type="button"
                  aria-expanded={active}
                  aria-describedby={active ? `${id}-tip-${i}` : undefined}
                  aria-label={`${i + 1}: ${n.title}`}
                  onFocus={() => setOpen(i)}
                  onMouseEnter={() => !pinned && setOpen(i)}
                  onMouseLeave={() => !pinned && setOpen(null)}
                  onBlur={() => !pinned && setOpen(null)}
                  onClick={() => {
                    const again = active && pinned;
                    setOpen(again ? null : i);
                    setPinned(!again);
                  }}
                  className={cn(
                    "relative isolate flex size-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 font-mono text-xs font-bold shadow-lg shadow-black/40 transition-transform",
                    "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white",
                    active
                      ? "scale-110 border-white bg-radar-glow text-radar-ink"
                      : "border-radar-ink/60 bg-radar-green text-radar-ink hover:scale-110",
                  )}
                >
                  {!active ? (
                    <span className="absolute inset-0 -z-10 rounded-full bg-radar-green/60 motion-safe:animate-ping" aria-hidden="true" />
                  ) : null}
                  {i + 1}
                </button>
                {active ? (
                  <div
                    role="tooltip"
                    id={`${id}-tip-${i}`}
                    className={cn(
                      "absolute z-10 w-64 max-w-[70vw] rounded-lg border border-radar-line bg-radar-ink/95 p-3 text-left shadow-2xl shadow-black/50 backdrop-blur",
                      right ? "right-5" : "left-5",
                      below ? "top-3" : "bottom-3",
                    )}
                  >
                    <div className="text-sm font-semibold text-[#f3f6f4]">{n.title}</div>
                    <p className="mt-1 text-[0.8rem] leading-snug text-radar-mist">{n.body}</p>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
      <ol className="mt-3 grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
        {notes.map((n, i) => (
          <li
            key={`${n.x}-${n.y}-${n.title}`}
            id={`${id}-note-${i}`}
            className={cn("flex gap-2 rounded-md px-1.5 py-1 transition-colors", open === i && "bg-fd-primary/10")}
          >
            <span
              className={cn(
                "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full font-mono text-[0.65rem] font-bold",
                open === i ? "bg-fd-primary text-fd-primary-foreground" : "bg-fd-muted text-fd-muted-foreground",
              )}
            >
              {i + 1}
            </span>
            <span className="text-fd-muted-foreground">
              <span className="font-medium text-fd-foreground">{n.title}.</span> {n.body}
            </span>
          </li>
        ))}
      </ol>
      {caption ? <figcaption className="mt-2 text-center text-sm text-fd-muted-foreground">{caption}</figcaption> : null}
    </figure>
  );
}

/** In the page's Markdown for agents (asMarkdown), the image and its notes as a numbered list. */
export function Annotated(props: { src: string; alt: string; caption?: string; notes: AnnotatedNote[] }) {
  return asMarkdown() ? `\n${annotatedMarkdown(props)}\n\n` : <AnnotatedView {...props} />;
}
