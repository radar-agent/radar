// A one-shot role's answer as a value of a shape its caller names (a TypeBox schema), never text to search. A harness
// that supports it holds the model to the schema itself (Supports.reply: Claude Code's --json-schema, pi's reply tool);
// one that doesn't is asked for it in the prompt, and the value is read from the reply's text. Either way the value is
// checked against the schema here, so a reply that isn't usable fails as a run, whatever the harness promised.
import type { Static, TSchema } from "typebox";
import { Value } from "typebox/value";

/** The schema as plain JSON Schema, for a harness's flag or file. */
export const jsonSchema = (s: TSchema): Record<string, unknown> => JSON.parse(JSON.stringify(s)) as Record<string, unknown>;

/** What a harness that can't hold a run to a schema is told, after the role's own prompt. */
export const replyAsk = (s: TSchema): string =>
  `Your answer is one JSON value matching this JSON Schema, and nothing else: no text before or after it.\n\n${JSON.stringify(jsonSchema(s))}`;

/** Every complete JSON object or array in `text`, in order: each candidate starts at an opening brace or bracket and
 *  ends where it closes, strings and escapes respected. Fenced ```json blocks come first. */
export function jsonValues(text: string): unknown[] {
  const out: unknown[] = [];
  const parse = (s: string) => {
    try {
      out.push(JSON.parse(s));
      return true;
    } catch {
      return false;
    }
  };
  for (const m of text.matchAll(/```json\s*([\s\S]*?)```/g)) parse((m[1] ?? "").trim());
  for (let start = 0; start < text.length; start++) {
    const open = text[start];
    if (open !== "{" && open !== "[") continue;
    const stack: string[] = [];
    let inStr = false;
    let esc = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === "{" || ch === "[") stack.push(ch === "{" ? "}" : "]");
      else if (ch === "}" || ch === "]") {
        if (stack.pop() !== ch) break;
        if (!stack.length) {
          if (parse(text.slice(start, i + 1))) start = i;
          break;
        }
      }
    }
  }
  return out;
}

export type Reply<S extends TSchema> = { ok: true; value: Static<S> } | { ok: false; error: string };

/** The run's answer as a value of `schema`: what the harness handed back, else the first JSON value in its text that
 *  fits. None fits: why, from the schema's first complaints about the likeliest candidate. */
export function readReply<S extends TSchema>(schema: S, r: { reply?: unknown; text: string }): Reply<S> {
  const candidates = [...(r.reply !== undefined ? [r.reply] : []), ...jsonValues(r.text)];
  for (const v of candidates) if (Value.Check(schema, v)) return { ok: true, value: v as Static<S> };
  const first = candidates[0];
  if (first === undefined) return { ok: false, error: `no JSON in the reply: ${r.text.trim().slice(0, 200) || "(empty)"}` };
  const why = [...Value.Errors(schema, first)]
    .slice(0, 3)
    .map((e) => `${e.instancePath || "/"} ${e.message}`)
    .join("; ");
  return { ok: false, error: `the reply doesn't fit its shape: ${why}` };
}
