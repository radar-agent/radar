import type * as React from "react";
import { cn } from "@/lib/utils";

export const fieldClass =
  "w-full min-w-0 rounded-md border border-input bg-background px-3 py-1.5 text-sm shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:opacity-50";

export const Input = ({ className, ...p }: React.ComponentProps<"input">) => (
  <input data-slot="input" className={cn(fieldClass, "h-9", className)} {...p} />
);
export const Textarea = ({ className, ...p }: React.ComponentProps<"textarea">) => (
  <textarea data-slot="textarea" className={cn(fieldClass, "min-h-20 py-2 field-sizing-content", className)} {...p} />
);
export const NativeSelect = ({ className, ...p }: React.ComponentProps<"select">) => (
  <select className={cn(fieldClass, "h-9", className)} {...p} />
);
export const Label = ({ className, ...p }: React.ComponentProps<"label">) => (
  // biome-ignore lint/a11y/noLabelWithoutControl: a styled wrapper; its callers pass htmlFor or the children with the control
  <label className={cn("text-sm font-medium", className)} {...p} />
);
