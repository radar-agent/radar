import type * as React from "react";
import { cn } from "@/lib/utils";

export const Skeleton = ({ className, ...p }: React.ComponentProps<"div">) => (
  <div className={cn("animate-pulse rounded-md bg-muted", className)} {...p} />
);
export const Separator = ({ className }: { className?: string }) => <hr className={cn("h-px w-full border-0 bg-border", className)} />;
/** The server renders and escapes markdown; this only places it. */
export const Markdown = ({ html, className }: { html?: string | null; className?: string }) =>
  html ? (
    // biome-ignore lint/security/noDangerouslySetInnerHtml: the server's src/render/markdown.ts made this HTML; it escapes raw HTML and allows only safe link and image URLs
    <div className={cn("md", className)} dangerouslySetInnerHTML={{ __html: html }} />
  ) : null;
export function Empty({ icon, title, children }: { icon?: React.ReactNode; title: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-6 py-14 text-center">
      {icon ? <div className="mb-1 text-muted-foreground [&_svg]:size-8">{icon}</div> : null}
      <div className="font-heading text-heading">{title}</div>
      {children ? <div className="max-w-md text-sm text-muted-foreground">{children}</div> : null}
    </div>
  );
}
export const PageHeader = ({
  title,
  sub,
  eyebrow,
  children,
}: {
  title: React.ReactNode;
  sub?: React.ReactNode;
  eyebrow?: React.ReactNode;
  children?: React.ReactNode;
}) => (
  <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
    <div className="min-w-0">
      {eyebrow ? <div className="mb-1 font-mono text-xs text-muted-foreground">{eyebrow}</div> : null}
      <h1 className="text-2xl">{title}</h1>
      {sub ? <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{sub}</p> : null}
    </div>
    {children ? <div className="flex flex-wrap items-center gap-2">{children}</div> : null}
  </div>
);
