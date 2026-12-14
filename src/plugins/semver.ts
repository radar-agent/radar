// Version ranges as plugins write them (`>=3.9,<4.0`, `>=18`, `^1.2`, `~7.1`, `7.x`, `*`): enough of npm's and PEP 440's
// grammar for a requirement, with no dependency. A version is read as its first dotted number (`ffmpeg version 7.1.1`).

/** The first dotted number in a program's output, as numbers: `ffmpeg version 7.1.1-tessus` is [7, 1, 1]. */
export function versionIn(text: string): number[] | null {
  const m = /(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(text);
  if (!m) return null;
  return [m[1], m[2], m[3]].filter((x) => x !== undefined).map(Number);
}

const cmp = (a: number[], b: number[]): number => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
};

/** One comparison of a range: `>=3.9`, `^1.2`, `7.x`. */
function one(v: number[], part: string): boolean {
  const p = part.trim();
  if (!p || p === "*" || p === "x") return true;
  const m = /^(>=|<=|>|<|==|=|\^|~=|~)?\s*v?([\d.x*]+)$/.exec(p);
  if (!m) throw new Error(`can't read the version range ${JSON.stringify(part)}`);
  const op = m[1] ?? "";
  const raw = (m[2] as string).split(".");
  const wild = raw.findIndex((x) => x === "x" || x === "*");
  const want = (wild < 0 ? raw : raw.slice(0, wild)).map(Number);
  if (wild >= 0 || (!op && want.length < 3)) return want.every((n, i) => v[i] === n);
  const c = cmp(v, want);
  switch (op) {
    case ">=":
      return c >= 0;
    case "<=":
      return c <= 0;
    case ">":
      return c > 0;
    case "<":
      return c < 0;
    case "^": {
      const lead = want.findIndex((n) => n !== 0);
      const at = lead < 0 ? want.length - 1 : lead;
      return c >= 0 && want.slice(0, at + 1).every((n, i) => v[i] === n);
    }
    case "~":
    case "~=": {
      // npm's ~1.2.3 is >=1.2.3 <1.3; PEP 440's ~=3.9 is >=3.9, ==3.*.
      const keep = op === "~" ? Math.min(2, want.length) : Math.max(1, want.length - 1);
      return c >= 0 && want.slice(0, keep).every((n, i) => v[i] === n);
    }
    default:
      return c === 0;
  }
}

/** Whether `version` is in `range`: comparisons joined by `,` or spaces all hold; `||` between alternatives. */
export function satisfies(version: number[] | string, range: string): boolean {
  const v = typeof version === "string" ? versionIn(version) : version;
  if (!v) return false;
  return range.split("||").some((alt) =>
    alt
      .replace(/(>=|<=|>|<|==|=|\^|~=|~)\s+/g, "$1")
      .split(/[\s,]+/)
      .filter(Boolean)
      .every((p) => one(v, p)),
  );
}

/** Whether `range` can be read at all: for checking a manifest before anything runs. */
export function validRange(range: string): boolean {
  try {
    satisfies([0], range);
    return true;
  } catch {
    return false;
  }
}
