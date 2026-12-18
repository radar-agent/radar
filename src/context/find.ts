// Finding what to use by what it's for: `radar find "<what you want to do>"` ranks Radar's commands, skills and
// settings, and what modules add (FIND_SOURCES), by the words of the request. An agent that doesn't know a name finds
// it there instead of carrying every list in its prompt; the compiler uses the same ranking to point a run at the
// skills that fit its task (src/context/compile.ts, skillHints).
import type { Home } from "../lib/home.ts";
import { point } from "../lib/modules.ts";

/** One thing an agent can use: its kind (`command`, `skill`, `setting`, `node type`…), its name, what it's for, and
 *  the command that uses it or says more. */
export type Findable = { kind: string; name: string; what: string; use: string };

/** What a module offers beyond its commands, for `radar find`: a workflow's node types. */
export const FIND_SOURCES = point<(c: { home: Home }) => Findable[]>("find-sources");

const STOP = new Set(
  "a an the to of for and or in on at by with from into about how do does i me my we our you your what which who is are be it its this that these those can could would should want need please some any radar there their them then than so if when".split(
    " ",
  ),
);

/** A word's stem, so `stopping`, `stops` and `stop` meet, and `merges` and `merge`. */
function stem(w: string): string {
  let s = w;
  for (const suffix of ["ing", "ies", "ed", "es", "s", "e"]) {
    if (s.endsWith(suffix) && s.length - suffix.length >= 3 && !(suffix === "s" && s.endsWith("ss"))) {
      s = s.slice(0, -suffix.length) + (suffix === "ies" ? "y" : "");
      break;
    }
  }
  return s.length > 3 && s.at(-1) === s.at(-2) ? s.slice(0, -1) : s;
}

/** The words of `text` that carry meaning, stemmed; a camelCase name (`maxWorkers`) is its words. */
export function terms(text: string): string[] {
  return [
    ...new Set(
      text
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length > 1 && !STOP.has(w))
        .map(stem),
    ),
  ];
}

/** Words people use for the same thing in Radar: a request in one finds what's written in another. */
const SAME = [
  "ticket task",
  "workstream stream",
  "new create file add make open start",
  "worker agent",
  "model configuration route",
  "setting config option",
  "undo revert restore rollback",
  "show see view list look",
  "person human",
  "ask question",
  "connect integrate service",
  "pr pull",
  "merge land",
].map((g) => g.split(" ").map(stem));

/** A query word and the words that mean the same. */
const alike = (w: string): string[] => [...new Set(SAME.filter((g) => g.includes(w)).flat())].filter((x) => x !== w);

/** How much each kind of answer counts against the others: a setting's name (`maxWorkers`) matches words a command
 *  is for, but a command or a skill is more often what's being looked for. */
const PRIOR: Record<string, number> = { setting: 0.6 };

export type Found = Findable & { score: number; matched: number };

/** `items` ranked by how well they answer `query`. Each query word scores by where it's found (the name 2, the command
 *  1.5, what it's for 1; a word that means the same, SAME, half that) times how rare it is among the items, so a word
 *  everything mentions decides little; a long description's matches count for less than a short one's, so an entry
 *  that mentions everything doesn't answer everything. Only items matching at least `min` of the query's words
 *  (default: a third of them, at least one) are kept, and each counts by the share of them it matched. `exact`: only
 *  the query's own words count, none that mean the same. */
export function rank(query: string, items: readonly Findable[], o: { min?: number; limit?: number; exact?: boolean } = {}): Found[] {
  const q = terms(query);
  if (!q.length) return [];
  const min = o.min ?? Math.max(1, Math.ceil(q.length / 3));
  const parsed = items.map((it) => ({
    it,
    name: new Set(terms(it.name)),
    // A command's flags (`--file`) say what it takes, not what it's for, and its placeholders (`<ticket>`) count as
    // what it's for.
    use: new Set(terms(it.use.replace(/--[\w-]+|<[^>]*>/g, " "))),
    what: new Set(terms(`${it.what} ${(it.use.match(/<[^>]*>/g) ?? []).join(" ")}`)),
  }));
  const df = new Map<string, number>();
  for (const p of parsed) for (const w of new Set([...p.name, ...p.use, ...p.what])) df.set(w, (df.get(w) ?? 0) + 1);
  const idf = (w: string) => Math.log(1 + parsed.length / (1 + (df.get(w) ?? 0)));
  const found: Found[] = [];
  for (const p of parsed) {
    const long = 1 / (1 + p.what.size / 30);
    let score = 0;
    let matched = 0;
    for (const w of q) {
      const others = o.exact ? [] : alike(w);
      const at = (set: Set<string>): [number, string] | null => {
        if (set.has(w)) return [2, w];
        const o = others.find((x) => set.has(x));
        return o ? [1, o] : null;
      };
      const hits = [
        [at(p.name), 2],
        [at(p.use), 1.5],
        [at(p.what), long],
      ] as const;
      let best = 0;
      for (const [hit, weight] of hits) if (hit) best = Math.max(best, hit[0] * weight * idf(hit[1]));
      if (best) matched++;
      score += best;
    }
    if (matched >= min) found.push({ ...p.it, score: score * (matched / q.length) * (PRIOR[p.it.kind] ?? 1), matched });
  }
  return found.sort((a, b) => b.score - a.score || a.name.length - b.name.length).slice(0, o.limit ?? 10);
}

/** Every module's contribution (a source that fails gives nothing). */
export function moduleFindables(home: Home): Findable[] {
  return FIND_SOURCES.list().flatMap((f) => {
    try {
      return f({ home });
    } catch {
      return [];
    }
  });
}
