// Radar's expression language, `radar/1` (docs/plans/workflow-language.md, "Expressions"): the conditions, contracts,
import { nowMs } from "./time.ts";

// filters and computed values of workflows. Small on purpose: literals, paths, comparisons, `and`/`or`/`not`, `in`,
// arithmetic and a few functions, with nothing that loops or calls out, and every evaluation bounded in steps. A path
// that names nothing is `null`, never an error, so `a.b == null` asks whether it's there. Templates are the same paths
// in braces: `Fix {triage.severity}: {run.title}`, strict, so a missing value is reported, never rendered blank.

export const EXPR_LANGUAGE = "radar/1";

export type Expr =
  | { k: "lit"; v: unknown }
  | { k: "path"; p: string[] }
  | { k: "list"; items: Expr[] }
  | { k: "not"; e: Expr }
  | { k: "neg"; e: Expr }
  | { k: "bin"; op: string; a: Expr; b: Expr }
  | { k: "call"; fn: string; args: Expr[] };

export class ExprError extends Error {
  override name = "ExprError";
  readonly at: number;
  constructor(message: string, at: number) {
    super(message);
    this.at = at;
  }
}

/** The functions an expression may call, with how many arguments each takes. */
export const FUNCTIONS: Record<string, { args: [number, number]; about: string }> = {
  length: { args: [1, 1], about: "a list's items or a text's characters" },
  lower: { args: [1, 1], about: "text in lowercase" },
  upper: { args: [1, 1], about: "text in uppercase" },
  contains: { args: [2, 2], about: "whether a list has an item, or a text a part" },
  matches: { args: [2, 2], about: "whether text matches a regular expression (case-insensitive)" },
  starts: { args: [2, 2], about: "whether text starts with another" },
  ends: { args: [2, 2], about: "whether text ends with another" },
  empty: { args: [1, 1], about: "whether a value is null, empty text or an empty list" },
  coalesce: { args: [1, 9], about: "the first value that isn't null" },
  number: { args: [1, 1], about: "text as a number (null when it isn't one)" },
  text: { args: [1, 1], about: "a value as text" },
  now: { args: [0, 0], about: "the time now, in ms" },
  minutes: { args: [1, 1], about: "n minutes, in ms" },
  hours: { args: [1, 1], about: "n hours, in ms" },
  days: { args: [1, 1], about: "n days, in ms" },
  if: { args: [3, 3], about: "the second value when the first holds, else the third" },
  join: { args: [1, 2], about: "a list's items as text, with a separator (default ', ')" },
  split: { args: [2, 2], about: "text split at a separator, as a list" },
  first: { args: [1, 1], about: "a list's first item (null when it's empty)" },
  last: { args: [1, 1], about: "a list's last item (null when it's empty)" },
  sum: { args: [1, 1], about: "a list's numbers added up" },
  min: { args: [1, 9], about: "the smallest number: of a list, or of the values given" },
  max: { args: [1, 9], about: "the largest number: of a list, or of the values given" },
  round: { args: [1, 2], about: "a number rounded, to a number of decimals (default 0)" },
};

const MAX_LENGTH = 2000;
const MAX_STEPS = 10_000;
const WORDS = new Set(["and", "or", "not", "in", "true", "false", "null"]);

type Tok = { t: "num" | "str" | "id" | "op" | "end"; v: string; at: number };

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i] as string;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const at = i;
    if (/[0-9]/.test(c)) {
      const m = /^\d+(\.\d+)?/.exec(src.slice(i)) as RegExpExecArray;
      out.push({ t: "num", v: m[0], at });
      i += m[0].length;
    } else if (c === '"' || c === "'") {
      let s = "";
      i++;
      while (i < src.length && src[i] !== c) {
        if (src[i] === "\\" && i + 1 < src.length) i++;
        s += src[i];
        i++;
      }
      if (i >= src.length) throw new ExprError("text that never ends: close it with the same quote", at);
      i++;
      out.push({ t: "str", v: s, at });
    } else if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(src.slice(i)) as RegExpExecArray;
      // A dash inside a name (`look-up-data`) is part of it; `a - b` has spaces.
      out.push({ t: "id", v: m[0], at });
      i += m[0].length;
    } else {
      const two = src.slice(i, i + 2);
      if (["==", "!=", "<=", ">=", "&&", "||"].includes(two)) {
        out.push({ t: "op", v: two === "&&" ? "and" : two === "||" ? "or" : two, at });
        i += 2;
      } else if ("<>+-*/%().,[]!".includes(c)) {
        out.push({ t: "op", v: c === "!" ? "not" : c, at });
        i++;
      } else throw new ExprError(`"${c}" means nothing here`, at);
    }
  }
  out.push({ t: "end", v: "", at: src.length });
  return out;
}

/** Parses an expression. Throws ExprError with where it went wrong. */
export function parseExpr(src: string): Expr {
  if (src.length > MAX_LENGTH) throw new ExprError(`an expression is at most ${MAX_LENGTH} characters`, 0);
  const toks = lex(src);
  let i = 0;
  const peek = () => toks[i] as Tok;
  const take = () => toks[i++] as Tok;
  const isOp = (v: string) => (peek().t === "op" || (peek().t === "id" && WORDS.has(peek().v))) && peek().v === v;
  const expect = (v: string) => {
    if (!isOp(v)) throw new ExprError(`expected "${v}"${peek().t === "end" ? " before the end" : `, not "${peek().v}"`}`, peek().at);
    take();
  };
  const levels: string[][] = [["or"], ["and"], ["==", "!=", "<", "<=", ">", ">=", "in"], ["+", "-"], ["*", "/", "%"]];
  const binary = (level: number): Expr => {
    if (level === levels.length) return unary();
    let a = binary(level + 1);
    for (;;) {
      const op = (levels[level] as string[]).find((o) => isOp(o));
      if (!op) return a;
      take();
      a = { k: "bin", op, a, b: binary(level + 1) };
    }
  };
  const unary = (): Expr => {
    if (isOp("not")) {
      take();
      return { k: "not", e: unary() };
    }
    if (isOp("-")) {
      take();
      return { k: "neg", e: unary() };
    }
    return primary();
  };
  const primary = (): Expr => {
    const t = take();
    if (t.t === "num") return { k: "lit", v: Number(t.v) };
    if (t.t === "str") return { k: "lit", v: t.v };
    if (t.t === "op" && t.v === "(") {
      const e = binary(0);
      expect(")");
      return e;
    }
    if (t.t === "op" && t.v === "[") {
      const items: Expr[] = [];
      while (!isOp("]")) {
        items.push(binary(0));
        if (!isOp("]")) expect(",");
      }
      take();
      return { k: "list", items };
    }
    if (t.t === "id") {
      if (t.v === "true" || t.v === "false") return { k: "lit", v: t.v === "true" };
      if (t.v === "null") return { k: "lit", v: null };
      if (WORDS.has(t.v)) throw new ExprError(`"${t.v}" needs something before it`, t.at);
      if (isOp("(")) {
        const fn = FUNCTIONS[t.v];
        if (!fn) throw new ExprError(`no function ${t.v} (${Object.keys(FUNCTIONS).join(", ")})`, t.at);
        take();
        const args: Expr[] = [];
        while (!isOp(")")) {
          args.push(binary(0));
          if (!isOp(")")) expect(",");
        }
        take();
        if (args.length < fn.args[0] || args.length > fn.args[1])
          throw new ExprError(
            `${t.v} takes ${fn.args[0] === fn.args[1] ? fn.args[0] : `${fn.args[0]} to ${fn.args[1]}`} argument${fn.args[1] === 1 ? "" : "s"}`,
            t.at,
          );
        return { k: "call", fn: t.v, args };
      }
      const p = [t.v];
      while (isOp(".")) {
        take();
        const n = take();
        if (n.t !== "id" && n.t !== "num") throw new ExprError("a path goes on with a name after the dot", n.at);
        p.push(n.v);
      }
      return { k: "path", p };
    }
    throw new ExprError(t.t === "end" ? "it ends too soon" : `"${t.v}" can't start a value`, t.at);
  };
  const e = binary(0);
  if (peek().t !== "end") throw new ExprError(`"${peek().v}" is left over: join it with and, or, or an operator`, peek().at);
  return e;
}

/** Every path an expression reads, each as its parts. */
export function pathsOf(e: Expr): string[][] {
  switch (e.k) {
    case "path":
      return [e.p];
    case "list":
      return e.items.flatMap(pathsOf);
    case "not":
    case "neg":
      return pathsOf(e.e);
    case "bin":
      return [...pathsOf(e.a), ...pathsOf(e.b)];
    case "call":
      return e.args.flatMap(pathsOf);
    default:
      return [];
  }
}

/** The paths read outside any `coalesce(…)`: one read inside it may be missing, since the fallback fills it. */
export function unguardedPaths(e: Expr): string[][] {
  switch (e.k) {
    case "path":
      return [e.p];
    case "list":
      return e.items.flatMap(unguardedPaths);
    case "not":
    case "neg":
      return unguardedPaths(e.e);
    case "bin":
      return [...unguardedPaths(e.a), ...unguardedPaths(e.b)];
    case "call":
      return e.fn === "coalesce" ? [] : e.args.flatMap(unguardedPaths);
    default:
      return [];
  }
}

/** Reads a value by its path; undefined when there's nothing there. */
export type Lookup = (path: string[]) => unknown;

/** The value at `path` in an object, or undefined. */
export function at(root: unknown, path: string[]): unknown {
  let v = root;
  for (const k of path) {
    if (v === null || typeof v !== "object") return undefined;
    v = (v as Record<string, unknown>)[k];
  }
  return v;
}

const eq = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  return JSON.stringify(a) === JSON.stringify(b);
};

const textOf = (v: unknown): string =>
  v === undefined || v === null ? "" : Array.isArray(v) ? v.map(textOf).join(", ") : typeof v === "object" ? JSON.stringify(v) : String(v);

/** Evaluates a parsed expression. A path that names nothing is null; a type that doesn't fit an operator is an
 *  ExprError, as is running past the step budget. */
export function evalExpr(e: Expr, lookup: Lookup, o: { now?: number; maxSteps?: number } = {}): unknown {
  let steps = 0;
  const max = o.maxSteps ?? MAX_STEPS;
  const num = (v: unknown, what: string): number => {
    if (typeof v !== "number" || Number.isNaN(v)) throw new ExprError(`${what} needs a number, not ${JSON.stringify(v ?? null)}`, 0);
    return v;
  };
  const go = (x: Expr): unknown => {
    if (++steps > max) throw new ExprError(`it took more than ${max} steps`, 0);
    switch (x.k) {
      case "lit":
        return x.v;
      case "path":
        return lookup(x.p) ?? null;
      case "list":
        return x.items.map(go);
      case "not":
        return !truthy(go(x.e));
      case "neg":
        return -num(go(x.e), "-");
      case "bin": {
        if (x.op === "and") return truthy(go(x.a)) && truthy(go(x.b));
        if (x.op === "or") return truthy(go(x.a)) || truthy(go(x.b));
        const a = go(x.a);
        const b = go(x.b);
        switch (x.op) {
          case "==":
            return eq(a ?? null, b ?? null);
          case "!=":
            return !eq(a ?? null, b ?? null);
          case "in":
            return Array.isArray(b) ? b.some((y) => eq(y, a)) : typeof b === "string" ? b.includes(textOf(a)) : false;
          case "<":
          case "<=":
          case ">":
          case ">=": {
            if (a === null || b === null || a === undefined || b === undefined) return false;
            const [l, r] = typeof a === "string" && typeof b === "string" ? [a, b] : [num(a, x.op), num(b, x.op)];
            return x.op === "<" ? l < r : x.op === "<=" ? l <= r : x.op === ">" ? l > r : l >= r;
          }
          case "+":
            if (typeof a === "string" || typeof b === "string") return textOf(a) + textOf(b);
            if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
            return num(a, "+") + num(b, "+");
          case "-":
            return num(a, "-") - num(b, "-");
          case "*":
            return num(a, "*") * num(b, "*");
          case "/":
            return num(b, "/") === 0 ? null : num(a, "/") / (b as number);
          case "%":
            return num(b, "%") === 0 ? null : num(a, "%") % (b as number);
        }
        throw new ExprError(`no operator ${x.op}`, 0);
      }
      case "call": {
        const v = x.args.map(go);
        const [a, b] = v;
        switch (x.fn) {
          case "length":
            return Array.isArray(a) ? a.length : typeof a === "string" ? a.length : a === null ? 0 : textOf(a).length;
          case "lower":
            return textOf(a).toLowerCase();
          case "upper":
            return textOf(a).toUpperCase();
          case "contains":
            return Array.isArray(a) ? a.some((y) => eq(y, b)) : textOf(a).includes(textOf(b));
          case "matches": {
            const re = textOf(b);
            if (re.length > 200) throw new ExprError("a pattern is at most 200 characters", 0);
            try {
              return new RegExp(re, "i").test(textOf(a));
            } catch (err) {
              throw new ExprError(`/${re}/ isn't a pattern: ${(err as Error).message}`, 0);
            }
          }
          case "starts":
            return textOf(a).startsWith(textOf(b));
          case "ends":
            return textOf(a).endsWith(textOf(b));
          case "empty":
            return a === null || a === undefined || a === "" || (Array.isArray(a) && !a.length);
          case "coalesce":
            return v.find((y) => y !== null && y !== undefined) ?? null;
          case "number": {
            const n = typeof a === "number" ? a : Number(textOf(a).trim());
            return textOf(a).trim() === "" || Number.isNaN(n) ? null : n;
          }
          case "text":
            return textOf(a);
          case "now":
            return o.now ?? nowMs();
          case "minutes":
            return num(a, "minutes") * 60_000;
          case "hours":
            return num(a, "hours") * 3_600_000;
          case "days":
            return num(a, "days") * 86_400_000;
          case "if":
            return truthy(a) ? b : v[2];
          case "join":
            return listOf(a, "join")
              .map(textOf)
              .join(b === undefined ? ", " : textOf(b));
          case "split": {
            const sep = textOf(b);
            return a === null ? [] : sep ? textOf(a).split(sep) : [...textOf(a)];
          }
          case "first":
            return listOf(a, "first")[0] ?? null;
          case "last":
            return listOf(a, "last").at(-1) ?? null;
          case "sum":
            return listOf(a, "sum").reduce((t: number, y) => t + num(y, "sum"), 0);
          case "min":
          case "max": {
            const ns = (v.length === 1 && Array.isArray(a) ? a : v).map((y) => num(y, x.fn));
            if (!ns.length) return null;
            return x.fn === "min" ? Math.min(...ns) : Math.max(...ns);
          }
          case "round": {
            const places = b === undefined ? 0 : num(b, "round");
            if (!Number.isInteger(places) || places < 0 || places > 10) throw new ExprError("round's decimals are 0 to 10", 0);
            const f = 10 ** places;
            return Math.round(num(a, "round") * f) / f;
          }
        }
        throw new ExprError(`no function ${x.fn}`, 0);
      }
    }
  };
  return go(e);
}

/** A value as a list for a function that takes one: null is an empty list, anything else not a list an error. */
function listOf(v: unknown, fn: string): unknown[] {
  if (v === null || v === undefined) return [];
  if (!Array.isArray(v)) throw new ExprError(`${fn} needs a list, not ${JSON.stringify(v)}`, 0);
  return v;
}

/** Whether a value counts as true: anything but false, null, 0, empty text and an empty list. */
export const truthy = (v: unknown): boolean =>
  !(v === false || v === null || v === undefined || v === 0 || v === "" || (Array.isArray(v) && v.length === 0));

/** Parses and evaluates in one step. */
export const evaluate = (src: string, lookup: Lookup, o: { now?: number } = {}): unknown => evalExpr(parseExpr(src), lookup, o);

const REF = /\{([A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*)\}/g;

/** The paths a template reads: `{triage.severity}` is ["triage", "severity"]. Braces around anything else (`{"a": 1}`)
 *  are text. */
export const templatePaths = (t: string): string[][] => [...t.matchAll(REF)].map((m) => (m[1] as string).split("."));

/** A template with each path replaced by its value (a list joined with commas), and the paths that had none. */
export function renderTemplate(t: string, lookup: Lookup): { text: string; missing: string[] } {
  const missing: string[] = [];
  const text = t.replace(REF, (_, ref: string) => {
    const v = lookup(ref.split("."));
    if (v === undefined || v === null) missing.push(`{${ref}}`);
    return textOf(v);
  });
  return { text, missing };
}

export { textOf as asText };
