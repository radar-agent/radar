// The small pieces every Insights card is built from: toggles, the empty state, the card head, the hold-while-loading
// fade, a reveal that opens in place without a layout jump, the interactive donut with its two-column legend, the
// segmented bar, and the keyboard rules (Enter or Space opens, Escape closes). Hover anywhere on a card highlights
// one series everywhere on it and dims the rest (lib/insights.ts says which colour each thing keeps).
import { ArrowUpRightIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useState } from "react";
import { Cell, Pie, PieChart } from "recharts";
import { CardHeader, CardTitle } from "@/components/ui/card";
import { ChartContainer } from "@/components/ui/chart";
import { fmtExact, pct, share } from "@/lib/insights";
import { cn } from "@/lib/utils";

/** A row of toggle buttons (one chosen), keyboard-reachable. */
export function Seg<T extends string>({
  value,
  options,
  onChange,
  label,
  size = "sm",
}: {
  value: T;
  options: { id: T; label: string; hint?: string }[];
  onChange: (v: T) => void;
  label: string;
  size?: "sm" | "xs";
}) {
  return (
    <fieldset aria-label={label} className="inline-flex min-w-auto shrink-0 rounded-lg border bg-background p-0.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={value === o.id}
          title={o.hint}
          onClick={() => onChange(o.id)}
          className={cn(
            "rounded-md px-2.5 font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
            size === "sm" ? "h-7 text-xs" : "h-6 text-[0.7rem]",
            value === o.id && "bg-accent text-heading shadow-xs",
          )}
        >
          {o.label}
        </button>
      ))}
    </fieldset>
  );
}

/** An empty card's body: the radar's plotting grid, and what would be here. */
export function Quiet({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "plot-grid flex min-h-28 items-center justify-center rounded-lg border border-dashed px-6 py-8 text-center text-sm text-muted-foreground",
        className,
      )}
    >
      <div className="max-w-sm">{children}</div>
    </div>
  );
}

export const Approx = () => (
  <span className="text-muted-foreground" title="Estimated: the provider reports the total, not what it was made of">
    ≈
  </span>
);

export function Head({ title, children, sub, className }: { title: ReactNode; children?: ReactNode; sub?: ReactNode; className?: string }) {
  return (
    <CardHeader className={cn("gap-1 pb-0", className)}>
      <div className="flex flex-wrap items-center gap-2">
        <CardTitle className="mr-auto">{title}</CardTitle>
        {children}
      </div>
      {sub ? <p className="text-xs text-muted-foreground">{sub}</p> : null}
    </CardHeader>
  );
}

/** Holds the last render, dimmed, while a new answer loads: no flash, no jump. */
export const Fade = ({ busy, children, className }: { busy: boolean; children: ReactNode; className?: string }) => (
  <div className={cn("transition-opacity duration-300", busy && "opacity-55", className)} aria-busy={busy}>
    {children}
  </div>
);

/** Opens in place: the height animates from nothing, so what's under it moves smoothly rather than jumping. */
export function Reveal({ open, children, className }: { open: boolean; children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "grid transition-[grid-template-rows,opacity] duration-300 ease-out",
        open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        className,
      )}
      aria-hidden={!open}
    >
      <div className="min-h-0 overflow-hidden">{open ? children : null}</div>
    </div>
  );
}

/** The panel a click opens: a title, a close button, Escape closes it. */
export function Panel({
  title,
  onClose,
  children,
  className,
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn("mt-3 rounded-lg border bg-muted/40 p-3 animate-in fade-in-0 slide-in-from-top-1", className)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
      aria-label={typeof title === "string" ? title : undefined}
    >
      <div className="mb-2 flex items-center gap-2">
        <h4 className="min-w-0 flex-1 truncate text-sm font-medium text-heading">{title}</h4>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          title="Close (Esc)"
          className="rounded-sm p-1 text-muted-foreground hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          <XIcon className="size-3.5" />
        </button>
      </div>
      {children}
    </section>
  );
}

/** Escape anywhere in a card closes what it has open. */
export const escCloses = (close: () => void) => (e: KeyboardEvent) => {
  if (e.key === "Escape") close();
};

export const Open = ({ to, children }: { to: string; children: ReactNode }) => (
  <a href={to} className="inline-flex items-center gap-1 text-sm">
    {children}
    <ArrowUpRightIcon className="size-3.5" />
  </a>
);
export const Chip = ({ children, onRemove }: { children: ReactNode; onRemove: () => void }) => (
  <span className="inline-flex h-7 items-center gap-1 rounded-md border bg-accent pr-0.5 pl-2 text-xs text-heading animate-in fade-in-0 zoom-in-95">
    {children}
    <button
      type="button"
      onClick={onRemove}
      aria-label="Remove this filter"
      className="rounded-sm p-1 text-muted-foreground hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
    >
      <XIcon className="size-3" />
    </button>
  </span>
);

/** A thin proportional bar under a ranking row, in the row's own colour. */
export function Meter({
  value,
  max,
  color = "var(--chart-1, var(--primary))",
  className,
}: {
  value: number;
  max: number;
  color?: string;
  className?: string;
}) {
  return (
    <div className={cn("h-1 overflow-hidden rounded-full bg-muted", className)}>
      <div
        className="h-1 rounded-full transition-[width] duration-500 ease-out"
        style={{ width: `${Math.max(0.5, share(value, max) * 100)}%`, background: color }}
      />
    </div>
  );
}

/** The chevron that opens a row's detail. */
export const Chevron = ({ open }: { open: boolean }) => (
  <ChevronRightIcon className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform duration-200", open && "rotate-90")} />
);

// ------------------------------------------------------------------------------------------------- the donut
export type StatSlice = {
  key: string;
  label: string;
  value: number;
  color: string;
  text: string;
  sub?: string;
  estimated?: boolean;
  hint?: string;
  exact?: string;
};

/** A donut and its two-column legend (≈value and share): pointing at a segment or an entry highlights it in both and
 *  the centre reads out its exact value; a click (or Enter) opens its breakdown, `open` says which is open. */
export function StatDonut({
  slices,
  center,
  hover,
  onHover,
  open,
  onOpen,
  size = 168,
}: {
  slices: StatSlice[];
  center: { value: string; label: string };
  hover: string | null;
  onHover: (k: string | null) => void;
  open?: string | null;
  onOpen?: (k: string | null) => void;
  size?: number;
}) {
  const total = slices.reduce((a, s) => a + s.value, 0);
  const h = slices.find((s) => s.key === (hover ?? open)) ?? null;
  const shown = slices.filter((s) => s.value > 0);
  const inner = Math.round(size * 0.33);
  const outer = Math.round(size * 0.48);
  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-center">
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <ChartContainer config={{}} style={{ width: size, height: size }}>
          <PieChart>
            <Pie
              data={shown}
              dataKey="value"
              nameKey="label"
              innerRadius={inner}
              outerRadius={outer}
              paddingAngle={shown.length > 1 ? 1.2 : 0}
              cornerRadius={3}
              stroke="var(--card)"
              strokeWidth={2}
              isAnimationActive
              animationDuration={500}
              onMouseEnter={(_, i) => onHover(shown[i]?.key ?? null)}
              onMouseLeave={() => onHover(null)}
              onClick={(_, i) => onOpen?.(open === shown[i]?.key ? null : (shown[i]?.key ?? null))}
              className={onOpen ? "cursor-pointer" : undefined}
            >
              {shown.map((s) => (
                <Cell
                  key={s.key}
                  fill={s.color}
                  fillOpacity={(hover ?? open) == null || (hover ?? open) === s.key ? 1 : 0.28}
                  className="transition-[fill-opacity] duration-200"
                />
              ))}
            </Pie>
          </PieChart>
        </ChartContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-9 text-center">
          <div className="font-heading text-lg leading-tight font-semibold text-heading">{h ? h.text : center.value}</div>
          <div className="line-clamp-2 text-[0.65rem] leading-tight text-muted-foreground">
            {h ? (
              <>
                {h.estimated ? "≈ " : ""}
                {pct(share(h.value, total), 1)} · {h.label}
              </>
            ) : (
              center.label
            )}
          </div>
          {h?.exact ? <div className="mt-0.5 font-mono text-[0.6rem] text-muted-foreground tabular-nums">{h.exact}</div> : null}
        </div>
      </div>
      <ul
        className="grid w-full min-w-0 grid-cols-1 gap-x-3 gap-y-0.5 text-[0.8rem] min-[440px]:grid-cols-2"
        onMouseLeave={() => onHover(null)}
      >
        {slices.map((s) => {
          const p = share(s.value, total);
          const on = open === s.key;
          const dim = (hover ?? open) != null && (hover ?? open) !== s.key;
          return (
            <li key={s.key}>
              <button
                type="button"
                aria-expanded={onOpen ? on : undefined}
                title={s.hint}
                onMouseEnter={() => onHover(s.key)}
                onFocus={() => onHover(s.key)}
                onBlur={() => onHover(null)}
                onClick={() => onOpen?.(on ? null : s.key)}
                disabled={!onOpen && false}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left transition-[background-color,opacity] duration-200 hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
                  on && "bg-accent hover:bg-accent",
                  dim && "opacity-45",
                  s.value === 0 && "opacity-40",
                )}
              >
                <span className="size-2.5 shrink-0 rounded-full" style={{ background: s.color }} />
                <span className="min-w-0 flex-1 truncate leading-snug text-foreground">{s.label}</span>
                <span className="font-mono text-xs text-heading tabular-nums">
                  {s.estimated ? "≈" : ""}
                  {s.text}
                </span>
                <span className="w-11 text-right font-mono text-[0.7rem] text-muted-foreground tabular-nums">
                  {p > 0 && p < 0.001 ? "<0.1%" : pct(p, p < 0.1 ? 1 : 0)}
                </span>
              </button>
              {s.sub ? (
                <div
                  className={cn(
                    "-mt-0.5 truncate pl-6 font-mono text-[0.65rem] text-muted-foreground transition-opacity",
                    dim && "opacity-45",
                  )}
                >
                  {s.sub}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------- segmented bar
export type BarPart = { key: string; value: number; color: string; label: string; detail?: ReactNode };

/** One whole split into parts, as a thin or tall bar; pointing at a part highlights it (and its legend entry, through
 *  `onHover`) and shows its exact value. `of`: the whole the bar is drawn against (a window), else the parts' sum. */
export function SegBar({
  parts,
  of,
  hover,
  onHover,
  onPick,
  tall,
  className,
  label,
  children,
}: {
  parts: BarPart[];
  of?: number;
  hover?: string | null;
  onHover?: (k: string | null) => void;
  onPick?: (k: string) => void;
  tall?: boolean;
  className?: string;
  label?: string;
  children?: ReactNode;
}) {
  const sum = parts.reduce((a, p) => a + p.value, 0);
  const whole = Math.max(of ?? sum, sum, 1);
  const [tip, setTip] = useState<{ part: BarPart; x: number } | null>(null);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: mouse-leave only hides the hover tooltip; it does nothing a keyboard user needs
    <div
      className={cn("relative", className)}
      onMouseLeave={() => {
        setTip(null);
        onHover?.(null);
      }}
    >
      <div
        className={cn("relative flex overflow-hidden rounded-[4px] bg-muted", tall ? "h-7" : "h-2")}
        role="img"
        aria-label={
          label ??
          parts
            .filter((p) => p.value > 0)
            .map((p) => `${p.label} ${fmtExact(p.value)} (${pct(share(p.value, whole), 1)})`)
            .join(", ")
        }
      >
        <div className="flex h-full gap-[2px]" style={{ width: `${Math.max(sum > 0 ? 0.8 : 0, (sum / whole) * 100)}%` }}>
          {parts
            .filter((p) => p.value > 0)
            .map((p) => (
              // biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: a segment of one role="img" bar; clicking it is a mouse shortcut for the legend's buttons, which are the keyboard path
              <span
                key={p.key}
                onMouseEnter={(e) => {
                  onHover?.(p.key);
                  setTip({ part: p, x: e.currentTarget.offsetLeft + e.currentTarget.offsetWidth / 2 });
                }}
                onClick={onPick ? () => onPick(p.key) : undefined}
                className={cn(
                  "h-full transition-[opacity,filter] duration-200 first:rounded-l-[4px] last:rounded-r-[4px]",
                  onPick && "cursor-pointer",
                  hover && hover !== p.key && "opacity-30",
                  hover === p.key && "brightness-110",
                )}
                style={{ flexGrow: p.value, flexBasis: 0, minWidth: 2, background: p.color }}
              />
            ))}
        </div>
        {children}
      </div>
      {tip ? (
        <div
          className="pointer-events-none absolute bottom-full z-30 mb-1.5 -translate-x-1/2 whitespace-nowrap rounded-md border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-lg"
          style={{ left: Math.min(Math.max(tip.x, 60), 2000) }}
        >
          <div className="flex items-center gap-2">
            <span className="h-0.5 w-3 rounded-full" style={{ background: tip.part.color }} />
            <span className="font-mono font-medium text-heading tabular-nums">{fmtExact(tip.part.value)}</span>
            <span className="text-muted-foreground">
              {tip.part.label} · {pct(share(tip.part.value, whole), 1)}
            </span>
          </div>
          {tip.part.detail ? <div className="mt-1 border-t pt-1 text-muted-foreground">{tip.part.detail}</div> : null}
        </div>
      ) : null}
    </div>
  );
}
