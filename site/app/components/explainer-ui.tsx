// The pieces the interactive explainers share: their frame, buttons, chips and command lines. Colours are the theme's
// (fd-*), so each reads in dark and light; amber marks what waits for a person, rose what's refused.
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export function Frame({
  label,
  aside,
  children,
  className,
}: {
  label: string;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <figure
      className={cn("not-prose my-8 overflow-hidden rounded-xl border border-fd-border bg-fd-card text-fd-card-foreground", className)}
    >
      <figcaption className="flex flex-wrap items-center justify-between gap-2 border-b border-fd-border px-4 py-2.5">
        <span className="plot-label text-fd-muted-foreground">{label}</span>
        {aside}
      </figcaption>
      {children}
    </figure>
  );
}

export function IconButton({
  label,
  onClick,
  children,
  disabled,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex size-8 items-center justify-center rounded-md border border-fd-border text-fd-muted-foreground transition-colors hover:border-fd-primary/60 hover:text-fd-foreground focus-visible:outline-2 focus-visible:outline-fd-ring disabled:opacity-40 disabled:hover:border-fd-border"
    >
      {children}
    </button>
  );
}

export type Tone = "muted" | "primary" | "live" | "wait" | "deny" | "done";

const TONES: Record<Tone, string> = {
  muted: "border-fd-border bg-fd-muted text-fd-muted-foreground",
  primary: "border-fd-primary/50 bg-fd-primary/10 text-fd-primary",
  live: "border-fd-primary bg-fd-primary text-fd-primary-foreground",
  wait: "border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  deny: "border-rose-500/50 bg-rose-500/10 text-rose-700 dark:text-rose-300",
  done: "border-fd-primary/40 bg-fd-accent text-fd-accent-foreground",
};

export function Chip({ tone = "muted", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[0.68rem] leading-tight",
        TONES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/** A command as typed, with the prompt. */
export function Command({ children }: { children: string }) {
  return (
    <code className="block overflow-x-auto whitespace-pre rounded-md border border-fd-border bg-fd-background px-3 py-2 font-mono text-[0.78rem] text-fd-foreground">
      <span className="select-none text-fd-primary">$ </span>
      {children}
    </code>
  );
}

/** A small, uppercase heading inside an explainer. */
export function Label({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("plot-label mb-2 text-fd-muted-foreground", className)}>{children}</div>;
}
