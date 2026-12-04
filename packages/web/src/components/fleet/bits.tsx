// Small pieces the fleet, team and machine views share: a count tile that filters, a meter, a sparkline, the context
// bar, and a side panel that Esc closes.
import { XIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { fmtPct, pressureVar } from "@/lib/fleet";
import { fmtTokens } from "@/lib/graph";
import { cn } from "@/lib/utils";

/** A big number with a label; pressed, it filters what it counts. Hovering it lights what it counts (`onHover`). */
export function Tile({
  label,
  value,
  sub,
  active,
  tone,
  onClick,
  onHover,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  active?: boolean;
  tone?: string;
  onClick?: () => void;
  onHover?: (on: boolean) => void;
}) {
  const Comp = onClick ? "button" : "div";
  return (
    <Comp
      {...(onClick ? { type: "button" as const, onClick, "aria-pressed": active } : {})}
      onMouseEnter={() => onHover?.(true)}
      onMouseLeave={() => onHover?.(false)}
      onFocus={() => onHover?.(true)}
      onBlur={() => onHover?.(false)}
      className={cn(
        "min-w-[7rem] flex-1 rounded-lg border bg-card px-3 py-2 text-left transition-[border-color,box-shadow] outline-none",
        onClick && "hover:border-ring/60 focus-visible:ring-[3px] focus-visible:ring-ring/50",
        active && "border-ring shadow-[0_0_0_1px_var(--ring)]",
      )}
    >
      <div className="plot-label flex items-center gap-1.5 text-muted-foreground">
        {tone ? <span className="size-1.5 rounded-full" style={{ background: tone }} /> : null}
        {label}
      </div>
      <div className="mt-0.5 font-heading text-2xl text-heading tabular-nums">{value}</div>
      {sub ? <div className="truncate text-xs text-muted-foreground">{sub}</div> : null}
    </Comp>
  );
}

/** A thin bar with its percentage, coloured by how full it is; "—" when unknown. */
/** A bar against 100 %, coloured by pressure, with its figure beside it (or above it, `stacked`, for a narrow cell). */
export function Meter({
  value,
  label,
  detail,
  className,
  stacked,
}: {
  value: number | null;
  label: string;
  detail?: string;
  className?: string;
  stacked?: boolean;
}) {
  const v = value === null ? null : Math.max(0, Math.min(100, value));
  return (
    <Tip
      label={
        <span>
          <span className="text-heading">{label}</span>: {v === null ? "not known" : `${v.toFixed(1)}%`}
          {detail ? (
            <>
              <br />
              {detail}
            </>
          ) : null}
        </span>
      }
    >
      <div
        className={cn(stacked ? "flex min-w-[3.5rem] flex-col-reverse gap-1" : "flex min-w-[5.5rem] items-center gap-2", className)}
        role="img"
        aria-label={`${label} ${v === null ? "unknown" : `${Math.round(v)}%`}`}
      >
        <div className={cn("h-1.5 overflow-hidden rounded-full bg-muted", stacked ? "w-full" : "flex-1")}>
          {v !== null ? (
            <div
              className="h-full rounded-full transition-[width] duration-500"
              style={{ width: `${Math.max(v, 1.5)}%`, background: pressureVar(v) }}
            />
          ) : null}
        </div>
        <span className={cn("shrink-0 font-mono text-xs tabular-nums text-heading", !stacked && "w-9 text-right")}>{fmtPct(v)}</span>
      </div>
    </Tip>
  );
}

/** One series over time, 0–100 %: a 2px line with a hover readout. */
export function Sparkline({ points, label, height = 36 }: { points: [number, number | null][]; label: string; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const ref = useRef<SVGSVGElement>(null);
  const known = points.filter((p): p is [number, number] => p[1] !== null);
  if (known.length < 2)
    return (
      <div className="flex items-center text-xs text-muted-foreground" style={{ height }}>
        Not enough samples yet
      </div>
    );
  const W = 200;
  const t0 = known[0]?.[0] ?? 0;
  const t1 = known.at(-1)?.[0] ?? 1;
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * W;
  const y = (v: number) => height - 3 - (v / 100) * (height - 6);
  const d = known.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join("");
  const h = hover !== null ? known[hover] : null;
  return (
    <div className="relative">
      <svg
        ref={ref}
        viewBox={`0 0 ${W} ${height}`}
        preserveAspectRatio="none"
        className="block w-full"
        style={{ height }}
        role="img"
        aria-label={`${label} over the last hour: ${known.map((p) => Math.round(p[1])).join(", ")}%`}
        onMouseMove={(e) => {
          const r = ref.current?.getBoundingClientRect();
          if (!r) return;
          const t = t0 + ((e.clientX - r.left) / r.width) * (t1 - t0);
          let best = 0;
          known.forEach((p, i) => {
            if (Math.abs(p[0] - t) < Math.abs((known[best]?.[0] ?? 0) - t)) best = i;
          });
          setHover(best);
        }}
        onMouseLeave={() => setHover(null)}
      >
        <line x1={0} x2={W} y1={y(0)} y2={y(0)} stroke="var(--border)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        <path d={d} fill="none" stroke="var(--color-chart-1)" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        {h ? (
          <line
            x1={x(h[0])}
            x2={x(h[0])}
            y1={0}
            y2={height}
            stroke="var(--muted-foreground)"
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
            strokeDasharray="2 2"
          />
        ) : null}
      </svg>
      {h ? (
        <div
          className="pointer-events-none absolute -top-7 rounded border bg-popover px-1.5 py-0.5 font-mono text-[0.65rem] whitespace-nowrap text-popover-foreground shadow"
          style={{ left: `${(x(h[0]) / W) * 100}%`, transform: "translateX(-50%)" }}
        >
          {new Date(h[0]).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} · {fmtPct(h[1])}
        </div>
      ) : null}
    </div>
  );
}

export type ContextSegment = { key: string; label: string; tokens: number; color: string };

/** The context an agent holds against its model's window, as segments by category, the rest of the window empty.
 *  Today the fleet knows only the total (one segment); the Insights work's categories plug in here as more segments. */
export function ContextBar({
  segments,
  window,
  thin,
  className,
}: {
  segments: ContextSegment[];
  window: number | null;
  thin?: boolean;
  className?: string;
}) {
  const used = segments.reduce((n, s) => n + s.tokens, 0);
  // Without the model's window there's nothing to measure against: an empty dashed track, never a full bar.
  if (!window && used) {
    return (
      <Tip
        label={
          <span>
            {used.toLocaleString()} tokens of context
            <span className="block text-muted-foreground">Radar doesn't know this model's window, so there's no share to show</span>
          </span>
        }
      >
        <div
          className={cn("w-full rounded-full border border-dashed", thin ? "h-1" : "h-2", className)}
          role="img"
          aria-label={`${used.toLocaleString()} tokens of context; the window isn't known`}
        />
      </Tip>
    );
  }
  const of = window && window > used ? window : used || 1;
  const p = window ? (used / window) * 100 : null;
  return (
    <Tip
      label={
        <span>
          {segments.map((s) => (
            <span key={s.key} className="block">
              {s.label}: {s.tokens.toLocaleString()} tokens
            </span>
          ))}
          {window ? (
            <span className="block text-muted-foreground">
              {fmtPct(p)} of a {fmtTokens(window)} window
            </span>
          ) : (
            <span className="block text-muted-foreground">The model's window isn't known</span>
          )}
        </span>
      }
    >
      <div
        className={cn("flex w-full gap-[2px] overflow-hidden rounded-full bg-muted", thin ? "h-1" : "h-2", className)}
        role="img"
        aria-label={`${used.toLocaleString()} tokens of context${window ? `, ${fmtPct(p)} of the window` : ""}`}
      >
        {segments
          .filter((s) => s.tokens > 0)
          .map((s) => (
            <div
              key={s.key}
              className="h-full transition-[width] duration-500 first:rounded-l-full last:rounded-r-full"
              style={{ width: `${(s.tokens / of) * 100}%`, background: s.color }}
            />
          ))}
      </div>
    </Tip>
  );
}

/** One segment for an agent's whole context, coloured by how full the window is. */
export const contextSegments = (context: number | null, window: number | null): ContextSegment[] =>
  context ? [{ key: "context", label: "Context", tokens: context, color: pressureVar(window ? (context / window) * 100 : null) }] : [];

/** Closes on Esc while `open`. */
export function useEscape(open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const on = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [open, close]);
}

/** A panel from the right edge (full width on a phone): Esc or the close button closes it, focus moves into it. */
export function SidePanel({
  open,
  onClose,
  title,
  sub,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  sub?: ReactNode;
  children: ReactNode /** Pinned under the scrolling body (the tell box). */;
  footer?: ReactNode;
}) {
  useEscape(open, onClose);
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (open) ref.current?.focus();
  }, [open]);
  return (
    <div className={cn("fixed inset-0 z-40 transition-[visibility] duration-200", open ? "visible" : "invisible")} aria-hidden={!open}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: the backdrop's click is a mouse convenience; Escape (useEscape) and the panel's close button are the keyboard path */}
      <div
        className={cn("absolute inset-0 bg-background/40 transition-opacity duration-200", open ? "opacity-100" : "opacity-0")}
        onClick={onClose}
      />
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        className={cn(
          "absolute top-0 right-0 flex h-full w-full max-w-[520px] flex-col border-l bg-card shadow-2xl outline-none transition-transform duration-200 ease-out",
          open ? "translate-x-0" : "translate-x-full",
        )}
      >
        <div className="flex items-start gap-3 border-b px-5 py-4">
          <div className="min-w-0 flex-1">
            <div id={id} className="font-heading text-heading">
              {title}
            </div>
            {sub ? <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div> : null}
          </div>
          <Button size="icon-sm" variant="ghost" onClick={onClose} aria-label="Close (Esc)">
            <XIcon />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{open ? children : null}</div>
        {open && footer ? <div className="border-t px-5 py-3">{footer}</div> : null}
      </div>
    </div>
  );
}
