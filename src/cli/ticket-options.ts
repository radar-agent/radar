// Flags modules add to `radar new` (src/cli/commands/new.ts), each also a parameter of the `new` tool: checked before
// the ticket is filed, acted on once it is (the trackers module's --issue and --internal).
import type { TSchema } from "typebox";
import { point } from "../lib/modules.ts";
import type { Record_ } from "../resources/registry.ts";
import type { Args } from "./args.ts";
import type { Ctx } from "./context.ts";

export type NewTicketOption = {
  /** Its flags without the dashes, each with the `new` tool's parameter for it (named with underscores). */
  flags: Record<string, TSchema>;
  /** Those of its flags whose value is free text (a description, a reason), for the policy (Command.text). */
  text?: readonly string[];
  /** Refuses before anything is filed, by throwing (a UsageError saying why). `input` is what would be filed. */
  check?: (c: Ctx, a: Args, input: Record_) => void;
  /** Acts on the ticket just filed; returns lines for whoever filed it. Throwing leaves the ticket filed, and says why. */
  filed: (c: Ctx, ticket: Record_, a: Args) => Promise<string[]> | string[];
};

export const NEW_TICKET_OPTIONS = point<NewTicketOption>("new-ticket-options");
