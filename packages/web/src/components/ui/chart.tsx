// shadcn/ui's Chart, trimmed: a Recharts container that sets each series' colour as a CSS variable (--color-<key>)
// from the theme's --chart-* palette, quiet axes and grid in the theme's own inks, and one tooltip for every chart.
// Values lead in the tooltip and names follow, keyed by a short stroke of the series colour (the dataviz rules).
import type * as React from "react";
import { ResponsiveContainer } from "recharts";
import { cn } from "@/lib/utils";

export type ChartConfig = Record<string, { label: string; color: string }>;

export function ChartContainer({
  config,
  className,
  children,
  ...p
}: React.ComponentProps<"div"> & { config: ChartConfig; children: React.ReactElement }) {
  const style = Object.fromEntries(Object.entries(config).map(([k, v]) => [`--color-${k}`, v.color])) as React.CSSProperties;
  return (
    <div
      data-slot="chart"
      className={cn(
        "relative w-full text-[0.7rem] [&_.recharts-cartesian-axis-tick_text]:fill-muted-foreground [&_.recharts-cartesian-grid_line]:stroke-border/70",
        "[&_.recharts-reference-line_line]:stroke-muted-foreground/60 [&_.recharts-surface]:outline-none [&_.recharts-wrapper]:outline-none [&_.recharts-sector]:outline-none",
        "[&_.recharts-rectangle.recharts-tooltip-cursor]:fill-muted/70 [&_.recharts-layer]:outline-none",
        className,
      )}
      style={{ ...style, ...p.style }}
      {...p}
    >
      <ResponsiveContainer width="100%" height="100%" minWidth={0} initialDimension={{ width: 320, height: 200 }}>
        {children}
      </ResponsiveContainer>
    </div>
  );
}

export type TipRow = { name: string; value: string; color?: string; muted?: boolean };

/** The tooltip card: a title, then one row per series (value first, then its name). */
export function TipCard({ title, rows, foot }: { title: React.ReactNode; rows: TipRow[]; foot?: React.ReactNode }) {
  return (
    <div className="pointer-events-none min-w-40 max-w-72 rounded-lg border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-lg">
      <div className="mb-1.5 font-medium text-heading">{title}</div>
      <div className="flex flex-col gap-1">
        {rows.map((r) => (
          <div key={r.name} className={cn("flex items-center gap-2", r.muted && "text-muted-foreground")}>
            {r.color ? (
              <span className="h-0.5 w-3 shrink-0 rounded-full" style={{ background: r.color }} />
            ) : (
              <span className="w-3 shrink-0" />
            )}
            <span className="font-mono font-medium text-heading tabular-nums">{r.value}</span>
            <span className="truncate text-muted-foreground">{r.name}</span>
          </div>
        ))}
      </div>
      {foot ? <div className="mt-1.5 border-t pt-1.5 text-muted-foreground">{foot}</div> : null}
    </div>
  );
}

/** A legend of swatches (rect for bars and areas), in the series' order. */
export function Legend({
  items,
  className,
}: {
  items: { key: string; label: string; color: string; hint?: string }[];
  className?: string;
}) {
  return (
    <ul className={cn("flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground", className)}>
      {items.map((i) => (
        <li key={i.key} className="flex items-center gap-1.5" title={i.hint}>
          <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: i.color }} />
          {i.label}
        </li>
      ))}
    </ul>
  );
}
