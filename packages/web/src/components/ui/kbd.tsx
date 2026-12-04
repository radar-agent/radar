import type * as React from "react";
import { cn } from "@/lib/utils";

export const Kbd = ({ className, ...p }: React.ComponentProps<"kbd">) => (
  <kbd
    className={cn(
      "pointer-events-none inline-flex h-5 min-w-5 items-center justify-center rounded-sm border border-b-2 bg-muted px-1 font-mono text-[0.65rem] font-medium text-muted-foreground select-none",
      "[[data-slot=button][class*=bg-primary]_&]:border-primary-foreground/30 [[data-slot=button][class*=bg-primary]_&]:bg-transparent [[data-slot=button][class*=bg-primary]_&]:text-primary-foreground/80",
      className,
    )}
    {...p}
  />
);
