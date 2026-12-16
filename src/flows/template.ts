// Templates in flows: a ticket's title and brief, a flow step's input, a trigger's title. `{name}` or `{a.b.c}` is
// replaced by a value of the context: `{title}`, `{brief}`, `{input.<name>}`, `{steps.<id>.<field>}` (a field of a
// step's output, or its `result`, `state`, `ticket` or `answer`; a parallel step's by branch, `{steps.<id>.<branch>.<field>}`),
// `{event.<field>}` (a trigger's event) and `{now}` (today's date). A list is joined with commas. A name that isn't
// there is a mistake the caller reports (a run with a missing value stops as stuck), never an empty value. Braces
// around anything else (`{"a": 1}`) are left as they are.

export type TemplateContext = Record<string, unknown>;

const REF = /\{([a-z][a-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*)\}/g;

/** The value at `path` in `ctx`, or undefined. */
function at(ctx: TemplateContext, path: string[]): unknown {
  let v: unknown = ctx;
  for (const k of path) {
    if (v === null || typeof v !== "object") return undefined;
    v = (v as Record<string, unknown>)[k];
  }
  return v;
}

const text = (v: unknown): string =>
  v === undefined || v === null ? "" : Array.isArray(v) ? v.map(text).join(", ") : typeof v === "object" ? JSON.stringify(v) : String(v);

/** `t` with every reference replaced by its value in `ctx`, and the references that have none. */
export function render(t: string, ctx: TemplateContext): { text: string; missing: string[] } {
  const missing: string[] = [];
  const out = t.replace(REF, (_, ref: string) => {
    const v = at(ctx, ref.split("."));
    if (v === undefined) missing.push(`{${ref}}`);
    return text(v);
  });
  return { text: out, missing };
}

/** The references in `t`, each as its path: `{steps.triage.severity}` is ["steps", "triage", "severity"]. */
export const refs = (t: string): string[][] => [...t.matchAll(REF)].map((m) => (m[1] as string).split("."));
