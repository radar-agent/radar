import { Toaster as Sonner } from "sonner";

export const Toaster = () => (
  <Sonner
    position="bottom-right"
    toastOptions={{
      classNames: {
        toast: "!bg-popover !text-popover-foreground !border-border !rounded-lg !font-sans",
        description: "!text-muted-foreground",
      },
    }}
  />
);
