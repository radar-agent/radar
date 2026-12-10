// Modules and extension points (docs/ARCHITECTURE.md, "Core and modules"). Core reads an extension point; a module adds to it
// when it's loaded. Nothing else names a module: removing one is its folder and its line in the list of modules
// (src/cli/modules.ts), and every extension point simply has less in it.

/** A piece of Radar that can be taken out. `register` adds its contributions to extension points; it runs once per
 *  load, after the modules it `needs`. */
export type Module = {
  id: string;
  /** What it gives, in a line (`radar doctor` names a module it couldn't load). */
  doc: string;
  /** Modules it can't work without. One that's missing means this one isn't loaded, and Radar says so. */
  needs?: string[];
  register: () => void;
};

/** One contribution and the module it came from. */
export type Owned<T> = { module: string; item: T };

/** A typed list modules add to and core reads. Declared in the layer of the code that reads it. */
export type Point<T> = {
  name: string;
  add: (...items: T[]) => void;
  /** What the loaded modules contributed, in load order. */
  list: () => T[];
  owned: () => Owned<T>[];
};

const points: Point<unknown>[] = [];
const contributions = new Map<string, Owned<unknown>[]>();
let registering: string | null = null;

export function point<T>(name: string): Point<T> {
  if (points.some((p) => p.name === name)) throw new Error(`extension point ${name} is declared twice`);
  contributions.set(name, []);
  const p: Point<T> = {
    name,
    add: (...items) => {
      if (!registering) throw new Error(`${name}: add to an extension point from a module's register()`);
      const module = registering;
      (contributions.get(name) as Owned<T>[]).push(...items.map((item) => ({ module, item })));
    },
    list: () => (contributions.get(name) as Owned<T>[]).map((o) => o.item),
    owned: () => [...(contributions.get(name) as Owned<T>[])],
  };
  points.push(p as Point<unknown>);
  return p;
}

export type LoadResult = { loaded: string[]; skipped: { id: string; why: string }[] };
let last: LoadResult = { loaded: [], skipped: [] };

/** Loads the modules: each one's `needs` first. One is skipped when a need is missing or skipped, when its needs run
 *  in a cycle, or when its `register` throws; so is any module that needs it. Empties every extension point first, so
 *  loading again starts clean. */
export function loadModules(list: Module[]): LoadResult {
  for (const k of contributions.keys()) contributions.set(k, []);
  const byId = new Map<string, Module>();
  const skipped: LoadResult["skipped"] = [];
  for (const m of list) {
    if (byId.has(m.id)) throw new Error(`two modules are called ${m.id}`);
    byId.set(m.id, m);
  }
  const loaded: string[] = [];
  const state = new Map<string, "visiting" | "loaded" | "skipped">();
  const visit = (m: Module): boolean => {
    const s = state.get(m.id);
    if (s === "loaded") return true;
    if (s === "skipped") return false;
    if (s === "visiting") return false;
    state.set(m.id, "visiting");
    for (const need of m.needs ?? []) {
      const dep = byId.get(need);
      const why = !dep
        ? `needs ${need}, which isn't installed`
        : state.get(need) === "visiting"
          ? `needs ${need}, which needs it back`
          : null;
      if (why || !visit(dep as Module)) {
        state.set(m.id, "skipped");
        skipped.push({ id: m.id, why: why ?? `needs ${need}, which isn't loaded` });
        return false;
      }
    }
    registering = m.id;
    try {
      m.register();
    } catch (e) {
      // A module that fails to register takes nothing with it: what it added so far is dropped.
      for (const [k, v] of contributions)
        contributions.set(
          k,
          v.filter((o) => o.module !== m.id),
        );
      state.set(m.id, "skipped");
      skipped.push({ id: m.id, why: `failed to load: ${e instanceof Error ? e.message : String(e)}` });
      return false;
    } finally {
      registering = null;
    }
    state.set(m.id, "loaded");
    loaded.push(m.id);
    return true;
  };
  for (const m of list) visit(m);
  last = { loaded, skipped };
  return last;
}

/** What the last load did: for `radar doctor`. */
export const moduleStatus = (): LoadResult => last;
