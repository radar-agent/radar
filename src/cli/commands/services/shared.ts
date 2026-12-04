// What the services commands (`radar connect`, `radar services`, `radar mcp`) share: when a service is read, as typed and
// as shown, and the one lookup of a service by its id (src/services/).
import type { Config } from "../../../lib/config.ts";
import { allServices } from "../../../services/index.ts";
import { UsageError } from "../../args.ts";

const DAY = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/** "mon-fri", "1-5", "mon,wed,fri" or "1,3,5" → ISO weekdays. */
export function parseDays(s: string): number[] {
  const one = (x: string) => {
    const n = /^\d$/.test(x) ? Number(x) : DAY.indexOf(x.slice(0, 3).toLowerCase()) + 1;
    if (n < 1 || n > 7) throw new UsageError(`--days: ${x}? (mon…sun or 1…7)`);
    return n;
  };
  return [
    ...new Set(
      s.split(",").flatMap((part) => {
        const [a, b] = part.trim().split("-");
        if (!b) return [one(a as string)];
        const out: number[] = [];
        for (let d = one(a as string); ; d = (d % 7) + 1) {
          out.push(d);
          if (d === one(b)) break;
        }
        return out;
      }),
    ),
  ].sort((x, y) => x - y);
}

export const daysText = (d: number[]) => d.map((n) => DAY[n - 1]).join(",");

/** The service `id` names, for `radar services <verb> <id>`; a usage error listing them when it names none. */
export function serviceArg(cfg: Config, verb: string, id: string | undefined) {
  const s = allServices(cfg).find((x) => x.id === id);
  if (!s)
    throw new UsageError(
      `radar services ${verb} <${allServices(cfg)
        .map((x) => x.id)
        .join("|")}>`,
    );
  return s;
}
