import { Tooltip as T } from "radix-ui";
import type * as React from "react";

export const TooltipProvider = ({ children }: { children: React.ReactNode }) => <T.Provider delayDuration={250}>{children}</T.Provider>;
export function Tip({
  label,
  children,
  side = "top",
  hidden,
}: {
  label: React.ReactNode;
  children: React.ReactNode;
  side?: "top" | "right" | "bottom" | "left";
  hidden?: boolean;
}) {
  return (
    <T.Root open={hidden ? false : undefined}>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content
          side={side}
          sideOffset={6}
          className="z-50 max-w-xs rounded-md border bg-popover px-2.5 py-1.5 text-xs leading-relaxed text-popover-foreground shadow-lg animate-in fade-in-0 zoom-in-95"
        >
          {label}
        </T.Content>
      </T.Portal>
    </T.Root>
  );
}
