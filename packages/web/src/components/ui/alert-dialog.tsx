import { AlertDialog as A } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";
import { buttonVariants } from "./button";

/** A confirmation: title, what happens, and two buttons. `onConfirm` runs on the confirm button (or Enter). */
export function Confirm(props: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description?: React.ReactNode;
  confirm?: string;
  destructive?: boolean;
  onConfirm: () => void;
}) {
  return (
    <A.Root open={props.open} onOpenChange={props.onOpenChange}>
      <A.Portal>
        <A.Overlay className="fixed inset-0 z-50 bg-black/50 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <A.Content className="fixed top-[50%] left-[50%] z-50 grid w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 rounded-lg border bg-popover p-6 shadow-2xl sm:max-w-md data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95">
          <A.Title className="text-lg">{props.title}</A.Title>
          {props.description ? <A.Description className="text-sm text-muted-foreground">{props.description}</A.Description> : null}
          <div className="flex justify-end gap-2">
            <A.Cancel className={buttonVariants({ variant: "outline" })}>Cancel</A.Cancel>
            <A.Action className={cn(buttonVariants({ variant: props.destructive ? "destructive" : "default" }))} onClick={props.onConfirm}>
              {props.confirm ?? "Confirm"}
            </A.Action>
          </div>
        </A.Content>
      </A.Portal>
    </A.Root>
  );
}
