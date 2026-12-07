// Redaction: the last line of defence for anything Radar writes down. Radar knows every value in its vault, so the
// exact values are replaced with their names («SLACK_BOT_TOKEN»), and well-known token shapes (Slack, GitHub,
// Linear, OpenAI, Anthropic, Google, AWS, npm, Notion, bearer headers) are masked even when Radar never stored them.
// Applied to logs, events and worker tabs. It can't rewrite what an agent's harness keeps in its own transcript, so a
// known value seen in an agent's output is also reported (see `exposed`), to be rotated.

const SHAPES: RegExp[] = [
  /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g, // Slack
  /\bxapp-\d-[A-Za-z0-9-]{10,}/g, // Slack app-level
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g, // GitHub
  /\bgithub_pat_[A-Za-z0-9_]{40,}/g,
  /\blin_(api|oauth)_[A-Za-z0-9]{20,}/g, // Linear
  /\bsk-(ant-|proj-)?[A-Za-z0-9_-]{24,}/g, // OpenAI, Anthropic
  /\bya29\.[A-Za-z0-9_-]{20,}/g, // Google OAuth access token
  /\bAIza[0-9A-Za-z_-]{35}\b/g, // Google API key
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /\bnpm_[A-Za-z0-9]{36}\b/g, // npm
  /\b(secret|ntn)_[A-Za-z0-9]{40,}/g, // Notion
  /(?<=\bauthorization:\s*(bearer|token)\s+)[A-Za-z0-9._~+/=-]{16,}/gi, // an Authorization header's credential
  /(?<=_authToken=)[^\s"']{8,}/g, // npmrc
];

let known: [string, string][] = []; // [value, name], longest first so a value containing another is replaced whole

/** Tells the redactor the vault's values (name -> value). Call once a process has read them. */
export function setKnown(values: Map<string, string>): void {
  known = [...values]
    .filter(([, v]) => v.length >= 8)
    .map(([n, v]) => [v, n] as [string, string])
    .sort((a, b) => b[0].length - a[0].length);
}

/** `text` with every known secret replaced by its name and every token-shaped string masked. */
export function redact(text: string): string {
  if (!text) return text;
  let out = text;
  for (const [v, n] of known) if (out.includes(v)) out = out.split(v).join(`«${n}»`);
  for (const re of SHAPES) out = out.replace(re, "«redacted»");
  return out;
}

/** Deep-redacts the strings in a JSON-able value (for event payloads and log fields). */
export function redactValue<T>(v: T): T {
  if (typeof v === "string") return redact(v) as T;
  if (Array.isArray(v)) return v.map(redactValue) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactValue(x)])) as T;
  return v;
}

/** The names of known secrets whose values appear in `text`: a leak worth rotating, not just masking. */
export function exposed(text: string): string[] {
  return known.filter(([v]) => text.includes(v)).map(([, n]) => n);
}

const PERSONAL: [RegExp, string | ((m: string) => string)][] = [
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "«email»"],
  [/\b\d{3}-\d{2}-\d{4}\b/g, "«id number»"],
  [/\b(?:\d{4}[ -]?){3}\d{1,7}\b/g, "«card»"],
  // A phone number: nine digits or more, in groups; a date (2026-12-07) has too few.
  [
    /(?<![\w.+])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{1,4}\)[\s.-]?)?\d[\d\s.-]{5,}\d(?!\w|\.\d)/g,
    (m) => (m.replace(/\D/g, "").length >= 9 ? "«phone»" : m),
  ],
];

/** `text` with a person's contact details (emails, phone numbers, card and id numbers) masked, for someone's words
 *  that a model will read (a customer's conversation). Secrets are masked too (`redact`). */
export function redactPersonal(text: string): string {
  let out = redact(text);
  for (const [re, as] of PERSONAL) out = out.replace(re, as as string);
  return out;
}
