import { DropdownMenu as D } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

export const DropdownMenu = D.Root;
export const DropdownMenuTrigger = D.Trigger;
export const DropdownMenuContent = ({ className, sideOffset = 4, ...p }: React.ComponentProps<typeof D.Content>) => (
  <D.Portal>
    <D.Content
      sideOffset={sideOffset}
      className={cn(
        "z-50 min-w-[12rem] overflow-hidden rounded-md border bg-popover p-1 text-popover-foreground shadow-lg data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95",
        className,
      )}
      {...p}
    />
  </D.Portal>
);
export const DropdownMenuItem = ({ className, ...p }: React.ComponentProps<typeof D.Item>) => (
  <D.Item
    className={cn(
      "relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none select-none focus:bg-accent focus:text-accent-foreground data-[disabled]:opacity-50 [&_svg]:size-4 [&_svg]:text-muted-foreground",
      className,
    )}
    {...p}
  />
);
export const DropdownMenuLabel = ({ className, ...p }: React.ComponentProps<typeof D.Label>) => (
  <D.Label className={cn("px-2 py-1.5 text-xs text-muted-foreground", className)} {...p} />
);
export const DropdownMenuSeparator = ({ className, ...p }: React.ComponentProps<typeof D.Separator>) => (
  <D.Separator className={cn("-mx-1 my-1 h-px bg-border", className)} {...p} />
);
