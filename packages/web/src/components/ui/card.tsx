import type * as React from "react";
import { cn } from "@/lib/utils";

export const Card = ({ className, ...p }: React.ComponentProps<"div">) => (
  <div data-slot="card" className={cn("bg-card text-card-foreground rounded-xl border", className)} {...p} />
);
export const CardHeader = ({ className, ...p }: React.ComponentProps<"div">) => (
  <div className={cn("flex flex-col gap-1 px-5 pt-4", className)} {...p} />
);
export const CardTitle = ({ className, ...p }: React.ComponentProps<"div">) => (
  <div className={cn("text-xs font-mono uppercase tracking-wider text-muted-foreground", className)} {...p} />
);
export const CardContent = ({ className, ...p }: React.ComponentProps<"div">) => <div className={cn("px-5 py-4", className)} {...p} />;
