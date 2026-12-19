// What modules add to every agent tool call (src/lib/modules.ts), run by the hook after the policy engine allowed it.
// `check` returns a reason to refuse the call, or null to let it through (the first refusal is the answer); `allowed`
// sees each call that goes ahead, to record what it does.
import type { Db } from "../data/db.ts";
import type { Config } from "../lib/config.ts";
import { point } from "../lib/modules.ts";
import type { Call } from "../policy/policy.ts";
import type { Role } from "../roles/roles.ts";

export type GuardCtx = { db: Db; cfg: Config; role: Role; actor: string; ticket: string | null };
/** `by`: the module that adds it. */
export type ToolGuard = {
  by: string;
  check?: (call: Call, c: GuardCtx) => string | null;
  allowed?: (call: Call, c: GuardCtx) => void;
};
export const TOOL_GUARDS = point<ToolGuard>("tool-guards");
