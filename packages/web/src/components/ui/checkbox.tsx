import { CheckIcon } from "lucide-react";
import { Checkbox as C } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

export const Checkbox = ({ className, ...p }: React.ComponentProps<typeof C.Root>) => (
  <C.Root
    className={cn(
      "peer size-4 shrink-0 rounded-[4px] border border-input shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground data-[state=checked]:border-primary",
      className,
    )}
    {...p}
  >
    <C.Indicator className="flex items-center justify-center">
      <CheckIcon className="size-3.5" />
    </C.Indicator>
  </C.Root>
);
