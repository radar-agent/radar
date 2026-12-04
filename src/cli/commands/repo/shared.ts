// What `radar repo add` and `radar repo set` share: their flags as the repo resource's fields.
import { type Args, bool, flag, inputFrom } from "../../args.ts";

/** Every flag as a field, with --pool as pool_size and --no-fetch as fetch false. */
export function repoInput(a: Args): Record<string, string> {
  const i: Record<string, string> = inputFrom(a, ["pool", "no-fetch"]);
  if (a.flags.has("pool")) i.pool_size = flag(a, "pool") as string;
  if (bool(a, "no-fetch")) i.fetch = "false";
  return i;
}
