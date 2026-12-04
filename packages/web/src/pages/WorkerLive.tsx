import { RadioIcon } from "lucide-react";
import { Card, CardContent, CardTitle } from "@/components/ui/card";
import { WorkerPanel } from "@/components/WorkerPanel";

/** A running worker, live, on its ticket's page: the worker panel, inline. */
export function WorkerLive({ id }: { id: string }) {
  return (
    <Card className="border-primary/40">
      <CardContent className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <RadioIcon className="size-4 text-primary" />
          <CardTitle>Working now</CardTitle>
        </div>
        <WorkerPanel id={id} />
      </CardContent>
    </Card>
  );
}
