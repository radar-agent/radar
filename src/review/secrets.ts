// The secret scan everything outbound passes before any model sees it. A hit stops the run and names the file and
// rule, never the matched text. The rules are the high-confidence ones from gitleaks' default set, plus generic
// assignment rules gated on entropy so `password = "changeme"` in a test doesn't trip them but a random value does.

export type Rule = { id: string; re: RegExp; entropy?: number };

export const RULES: Rule[] = [
  { id: "private-key", re: /-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY( BLOCK)?-----/ },
  { id: "aws-access-key-id", re: /\b(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16}\b/ },
  { id: "github-token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/ },
  { id: "github-fine-grained-pat", re: /\bgithub_pat_[A-Za-z0-9_]{60,}\b/ },
  { id: "gitlab-pat", re: /\bglpat-[A-Za-z0-9_-]{20,}\b/ },
  { id: "slack-token", re: /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/ },
  { id: "slack-webhook", re: /hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9+/]{20,}/ },
  { id: "anthropic-key", re: /\bsk-ant-(?:api|admin)\d{2}-[A-Za-z0-9_-]{80,}/ },
  { id: "openai-key", re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}T3BlbkFJ[A-Za-z0-9_-]{20,}/ },
  { id: "openai-key-legacy", re: /\bsk-(?:proj-)?[A-Za-z0-9]{48}\b/ },
  { id: "stripe-key", re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{20,}\b/ },
  { id: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: "linear-api-key", re: /\blin_(?:api|oauth)_[A-Za-z0-9]{40}\b/ },
  { id: "sendgrid-key", re: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/ },
  { id: "twilio-key", re: /\bSK[0-9a-fA-F]{32}\b/ },
  { id: "npm-token", re: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { id: "jwt", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  {
    id: "url-credentials",
    re: /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@'"]{1,64}:([^\s@/'"$<>{}]{8,})@[A-Za-z0-9.-]+/i,
    entropy: 3,
  },
  {
    id: "generic-secret-assignment",
    re: /(?:api[_-]?key|secret|token|passw(?:or)?d|client[_-]?secret|access[_-]?key|private[_-]?key)["']?\s*[:=]\s*["'`]([A-Za-z0-9+/=_.~-]{16,})["'`]/i,
    entropy: 3.5,
  },
  {
    // Unquoted, as a whole YAML/INI/shell line. Anchored to the line and without dots in the value, so
    // `token = process.env.TOKEN` in code doesn't trip it.
    id: "generic-secret-assignment-unquoted",
    re: /^[ \t]*(?:export[ \t]+)?[A-Za-z0-9_.-]*(?:api[_-]?key|secret|token|passw(?:or)?d|access[_-]?key|private[_-]?key)[A-Za-z0-9_.-]*[ \t]*[:=][ \t]*([A-Za-z0-9+/=_~-]{16,})[ \t]*$/im,
    entropy: 3.5,
  },
];

/** Shannon entropy in bits per character. */
export function entropy(s: string): number {
  const counts = new Map<string, number>();
  for (const c of s) counts.set(c, (counts.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) h -= (n / s.length) * Math.log2(n / s.length);
  return h;
}

/** Ids of the rules this text trips. A rule with an entropy floor only counts when its captured value
 * is that random. */
export function scanText(text: string): string[] {
  const hits: string[] = [];
  for (const rule of RULES) {
    const re = new RegExp(rule.re.source, `${rule.re.flags.replace("g", "")}g`);
    for (const m of text.matchAll(re)) {
      if (rule.entropy === undefined || entropy(m[1] ?? m[0]) >= rule.entropy) {
        hits.push(rule.id);
        break;
      }
    }
  }
  return hits;
}

/** A diff split for the scan: the rule hits in what it adds, per file (`rule (path)`; each file's added lines are
 *  scanned together, without the leading `+`, so line-anchored and multi-line rules see them as written), and the
 *  diff to send with any line that trips a rule and the change didn't write withheld: an unchanged or removed one, or
 *  an added one `upstream` says is already, unchanged, in that file on the repo's default branch (a merge of it brings
 *  it in). Those don't stop the run, but they aren't sent. */
export function scanDiff(
  diff: string,
  extra: (text: string) => string[] = () => [],
  upstream: (path: string, line: string) => boolean = () => false,
): { added: string[]; withheld: number; outbound: string } {
  const scan = (s: string) => [...scanText(s), ...extra(s)];
  const addedIn = new Map<string, string[]>();
  let path = "";
  let withheld = 0;
  const outbound = diff
    .split("\n")
    .map((l) => {
      if (l.startsWith("+++ ")) {
        path = l.slice(4).replace(/^b\//, "");
        return l;
      }
      if (l.startsWith("--- ")) return l;
      const ours = l.startsWith("+") && (!scan(l.slice(1)).length || !upstream(path, l.slice(1)));
      if (ours) {
        addedIn.set(path, [...(addedIn.get(path) ?? []), l.slice(1)]);
        return l;
      }
      if (!(l.startsWith(" ") || l.startsWith("-") || l.startsWith("+"))) return l;
      if (!scan(l.slice(1)).length) return l;
      withheld++;
      return `${l[0]}[a line Radar withheld: it matches a secret rule; it was already there, not this change's]`;
    })
    .join("\n");
  const added = [...addedIn].flatMap(([file, lines]) => [...new Set(scan(lines.join("\n")))].map((rule) => `${rule} (${file})`));
  return { added: [...new Set(added)], withheld, outbound };
}

export type SecretHit = { where: string; rules: string[] };

export class SecretFound extends Error {
  override name = "SecretFound";
  readonly hits: SecretHit[];
  constructor(hits: SecretHit[]) {
    super(
      `the secret scan stopped the run; nothing was sent to any model. Remove or move these, then run again:\n${hits
        .map((h) => `  ${h.where}  (${h.rules.join(", ")})`)
        .join("\n")}`,
    );
    this.hits = hits;
  }
}
