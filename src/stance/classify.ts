// Reading what kind of thing you said, so Radar knows how much weight to give it. Code, not a model: cues from speech
// acts, checked sentence by sentence.
//   ruling       a standing rule: permanence ("always", "never", "from now on", "going forward"), a decision ("we're
//                going with", "decided", "the rule is"). Only rulings may become accepted rules, and only after a
//                one-line confirmation of their scope.
//   instruction  do this, now: an imperative or a request ("fix the test", "can you add…"). Scoped to the task.
//   suggestion   an idea to weigh: hedged ("maybe", "what if", "could we", "I wonder", "I think we should"). Radar
//                weighs it on its merits and says so when it would do otherwise.
//   question     asking, not telling.
// Mixed messages are common; each sentence is classed, and the message takes the strongest kind present.

export type Kind = "ruling" | "instruction" | "suggestion" | "question" | "statement";
export type Sentence = { text: string; kind: Kind; cues: string[] };
export type Classification = { kind: Kind; sentences: Sentence[] };

const RULING: [RegExp, string][] = [
  // "always"/"never" count only when they govern the instruction ("always research first", "we should never…",
  // "make sure to always…"), not when they describe the code ("so they are never defined").
  [
    /^(please\s+|and\s+|so\s+|also\s+)?(always|never)\b|\b(we|you|i|let'?s|should|must|to|will|shall)\s+(always|never)\b|,\s*(always|never)\s+\w+/i,
    "always/never",
  ],
  [/\bfrom now on\b|\bgoing forward\b|\bfrom here on\b|\bin future\b|\bin the future\b|\bevery time\b|\bwhenever\b/i, "permanence"],
  [/\b(as a|standing|hard) rule\b|\bmake (it|this) a rule\b|\bthe rule is\b|\bpolicy\b/i, "rule"],
  [
    /\bwe('re| are) (going with|standardi[sz]ing on|doing|using)\b|\bwe (use|do|don't use|don't do)\b|\b(i|we)('ve| have)? decided\b|\bthe decision is\b|\bdecision:/i,
    "decision",
  ],
  [/\b(don't|do not) ever\b|\bnot ever\b/i, "never"],
];
const SUGGESTION: [RegExp, string][] = [
  [/\b(maybe|perhaps|possibly)\b/i, "hedge"],
  [/\bwhat if\b|\bhow about\b|\bwhat about\b/i, "what if"],
  [/\b(could|should|might) we\b|\bwe (could|might)\b/i, "could we"],
  [/\bi wonder\b|\bi('m| am) (thinking|wondering)\b|\bnot sure\b|\bidea:?\b|\bi('d| would) (like|love) to (try|explore|see)\b/i, "musing"],
  [/\bi think (we|you|it) should\b|\bit (might|would) be (nice|good|better)\b|\bwould it (make sense|be better)\b/i, "opinion"],
];
const REQUEST = /^(please\s+)?(can|could|would|will) you\b|^(i want|i'd like|i would like|i need|we need to|need you to|make sure)\b/i;
const IMPERATIVE =
  /^(please\s+)?(add|fix|make|build|create|remove|delete|update|write|run|change|use|implement|refactor|move|rename|set|deploy|ship|merge|revert|test|check|investigate|look|research|draft|send|review|port|start|stop|install|upgrade|bump|clean|document|split|combine|try|keep|let's|lets|go)\b/i;
const QUESTION_START = /^(what|why|how|when|where|who|which|is|are|was|were|do|does|did|can|could|should|would|will|has|have)\b/i;

/** Splits text into sentences (keeping code blocks out of it). */
export function sentences(text: string): string[] {
  const prose = text.replace(/```[\s\S]*?```/g, " ");
  return prose
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 1);
}

export function classifySentence(s: string): Sentence {
  const cues = (rules: [RegExp, string][]) => rules.filter(([re]) => re.test(s)).map(([, c]) => c);
  const ruling = cues(RULING);
  const suggestion = cues(SUGGESTION);
  // "Could you…" is a request (instruction); "could we…" is a suggestion; a hedge outweighs permanence ("maybe we
  // should always…" is an idea, not a ruling).
  if (ruling.length && !suggestion.length) return { text: s, kind: "ruling", cues: ruling };
  if (suggestion.length) return { text: s, kind: "suggestion", cues: suggestion };
  if (REQUEST.test(s) || IMPERATIVE.test(s)) return { text: s, kind: "instruction", cues: [REQUEST.test(s) ? "request" : "imperative"] };
  if (s.endsWith("?") || QUESTION_START.test(s)) return { text: s, kind: "question", cues: ["question"] };
  return { text: s, kind: "statement", cues: [] };
}

const RANK: Record<Kind, number> = { ruling: 4, instruction: 3, suggestion: 2, question: 1, statement: 0 };

export function classify(text: string): Classification {
  const ss = sentences(text).map(classifySentence);
  const kind = ss.reduce<Kind>((k, s) => (RANK[s.kind] > RANK[k] ? s.kind : k), "statement");
  return { kind, sentences: ss };
}

/** The note Radar's prompt hook adds to your message so the agent reads it the right way. Empty when the message is a
 * plain instruction or question: no need to spend tokens. */
export function stanceHint(c: Classification): string {
  const rulings = c.sentences.filter((s) => s.kind === "ruling");
  const suggestions = c.sentences.filter((s) => s.kind === "suggestion");
  const parts: string[] = [];
  if (rulings.length)
    parts.push(
      `[ruling check] This may be a standing ruling: ${rulings.map((s) => `"${s.text}"`).join(" ")}. ` +
        "Confirm in one line what it covers (all work, this project, this repo, one voice) before treating it as a rule; " +
        'once confirmed, record it: radar create journal --type ruling --title "…" --rule_statement "…" --rule_domain code|comms|docs|process --rule_scope global|repo:<name>|… --rule_strength must|prefer',
    );
  if (suggestions.length)
    parts.push(
      `[ruling check] Read as a suggestion, not a ruling: ${suggestions.map((s) => `"${s.text}"`).join(" ")}. ` +
        "Weigh it on its merits; if the evidence points elsewhere, say so once, with the evidence, then follow the user's call.",
    );
  return parts.join("\n");
}
