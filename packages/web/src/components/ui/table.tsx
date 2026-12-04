import type * as React from "react";
import { cn } from "@/lib/utils";

export const Table = ({ className, ...p }: React.ComponentProps<"table">) => (
  <div className="relative w-full overflow-x-auto">
    <table className={cn("w-full caption-bottom text-sm", className)} {...p} />
  </div>
);
export const THead = (p: React.ComponentProps<"thead">) => <thead className="[&_tr]:border-b" {...p} />;
export const TBody = (p: React.ComponentProps<"tbody">) => <tbody className="[&_tr:last-child]:border-0" {...p} />;
export const TR = ({ className, ...p }: React.ComponentProps<"tr">) => (
  <tr className={cn("border-b transition-colors", className)} {...p} />
);
export const TH = ({ className, ...p }: React.ComponentProps<"th">) => (
  <th
    className={cn(
      "h-9 px-2 text-left align-middle font-mono text-[0.68rem] font-medium uppercase tracking-wider text-muted-foreground whitespace-nowrap",
      className,
    )}
    {...p}
  />
);
export const TD = ({ className, ...p }: React.ComponentProps<"td">) => <td className={cn("p-2 align-top", className)} {...p} />;
