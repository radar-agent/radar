// Measuring how text is written, in code: sentence and word lengths, punctuation habits, contractions, person, how it
// opens. A voice's stats are computed from its corpus (no model), shown on its card as hard numbers the writer can aim
// for, and used to pick the most representative examples.

export type Stats = {
  words: number;
  sentences: number;
  /** Mean and spread of sentence length, in words. */
  sentenceMean: number;
  sentenceSd: number;
  /** Mean word length, in letters. */
  wordMean: number;
  /** Per 100 words. */
  commas: number;
  dashes: number;
  semicolons: number;
  colons: number;
  exclamations: number;
  questions: number;
  parens: number;
  /** Share of words that are contractions (don't, it's, we'll). */
  contractions: number;
  /** Per 100 words: I/me/my, we/us/our, you/your. */
  firstSingular: number;
  firstPlural: number;
  secondPerson: number;
  /** Share of lines that are list items. */
  bulletLines: number;
  /** Mean paragraph length, in sentences. */
  paragraphMean: number;
  emoji: number;
};

const per100 = (n: number, words: number) => (words ? Math.round((n / words) * 1000) / 10 : 0);
const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

export function stylometrics(text: string): Stats {
  const prose = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/https?:\/\/\S+/g, " ");
  const words = prose.match(/[\p{L}\p{N}'’]+/gu) ?? [];
  const sentences = prose
    .split(/(?<=[.!?])\s+|\n{2,}|\n(?=[-*•\d])/)
    .map((s) => s.trim())
    .filter((s) => /[\p{L}]/u.test(s));
  const lens = sentences.map((s) => (s.match(/[\p{L}\p{N}'’]+/gu) ?? []).length).filter((n) => n > 0);
  const mean = lens.length ? lens.reduce((a, b) => a + b, 0) / lens.length : 0;
  const sd = lens.length ? Math.sqrt(lens.reduce((a, b) => a + (b - mean) ** 2, 0) / lens.length) : 0;
  const count = (re: RegExp) => (prose.match(re) ?? []).length;
  const lower = words.map((w) => w.toLowerCase());
  const inSet = (set: string[]) => lower.filter((w) => set.includes(w)).length;
  const lines = text.split("\n").filter((l) => l.trim());
  const paragraphs = text.split(/\n{2,}/).filter((p) => p.trim());
  return {
    words: words.length,
    sentences: lens.length,
    sentenceMean: round(mean),
    sentenceSd: round(sd),
    wordMean: round(words.length ? words.reduce((a, w) => a + w.replace(/['’]/g, "").length, 0) / words.length : 0),
    commas: per100(count(/,/g), words.length),
    dashes: per100(count(/—|–| - /g), words.length),
    semicolons: per100(count(/;/g), words.length),
    colons: per100(count(/:(?!\/\/)/g), words.length),
    exclamations: per100(count(/!/g), words.length),
    questions: per100(count(/\?/g), words.length),
    parens: per100(count(/\(/g), words.length),
    contractions: words.length ? round(words.filter((w) => /\w['’](s|t|re|ve|ll|d|m)$/i.test(w)).length / words.length, 3) : 0,
    firstSingular: per100(inSet(["i", "me", "my", "mine", "i'm", "i've", "i'd", "i'll"]), words.length),
    firstPlural: per100(inSet(["we", "us", "our", "ours", "we're", "we've", "we'll", "we'd"]), words.length),
    secondPerson: per100(inSet(["you", "your", "yours", "you're", "you've", "you'll", "you'd"]), words.length),
    bulletLines: lines.length ? round(lines.filter((l) => /^\s*([-*•]|\d+[.)])\s/.test(l)).length / lines.length, 2) : 0,
    paragraphMean: paragraphs.length ? round(lens.length / paragraphs.length) : 0,
    emoji: per100(count(/\p{Extended_Pictographic}/gu), words.length),
  };
}

const FEATURES: (keyof Stats)[] = [
  "sentenceMean",
  "wordMean",
  "commas",
  "dashes",
  "contractions",
  "firstSingular",
  "firstPlural",
  "secondPerson",
  "bulletLines",
  "exclamations",
  "questions",
];

/** How far a passage's habits are from the corpus's (lower is more typical). */
export function distance(a: Stats, b: Stats): number {
  return FEATURES.reduce((d, k) => {
    const x = a[k] as number;
    const y = b[k] as number;
    const scale = Math.max(Math.abs(y), 1);
    return d + ((x - y) / scale) ** 2;
  }, 0);
}

/** Splits a corpus into passages worth using as examples: paragraphs or messages between 60 and 1200 characters. */
export function passages(texts: string[]): string[] {
  const out: string[] = [];
  for (const t of texts) {
    const parts = t.split(/\n{2,}|\n-{3,}\n|\n={3,}\n/).map((p) => p.trim());
    let buf = "";
    for (const p of parts) {
      if (/^#{1,6}\s/.test(p) && p.length < 120) continue;
      buf = buf ? `${buf}\n\n${p}` : p;
      if (buf.length >= 60) {
        if (buf.length <= 1200) out.push(buf);
        buf = "";
      }
    }
    if (buf.length >= 60 && buf.length <= 1200) out.push(buf);
  }
  return out;
}

/** The `n` passages most typical of the corpus, kept varied (no two starting the same way, mixed lengths). */
export function pickExamples(texts: string[], n = 5): string[] {
  const all = passages(texts);
  if (!all.length) return [];
  const corpus = stylometrics(texts.join("\n\n"));
  const ranked = all.map((p) => ({ p, d: distance(stylometrics(p), corpus) })).sort((a, b) => a.d - b.d);
  const chosen: string[] = [];
  for (const { p } of ranked) {
    const start = p.slice(0, 20).toLowerCase();
    if (chosen.some((c) => c.slice(0, 20).toLowerCase() === start)) continue;
    chosen.push(p);
    if (chosen.length >= n) break;
  }
  return chosen;
}

/** The stats as a few lines a writer can aim for. */
export function describeStats(s: Stats): string {
  const bits = [
    `sentences average ${s.sentenceMean} words (spread ${s.sentenceSd})`,
    `${s.commas} commas, ${s.dashes} dashes, ${s.colons} colons, ${s.semicolons} semicolons per 100 words`,
    `contractions in ${Math.round(s.contractions * 100)}% of words`,
    `per 100 words: I/me ${s.firstSingular}, we/us ${s.firstPlural}, you ${s.secondPerson}`,
    s.exclamations ? `${s.exclamations} exclamation marks per 100 words` : "no exclamation marks",
    s.bulletLines > 0.2 ? `${Math.round(s.bulletLines * 100)}% of lines are list items` : "mostly prose, few lists",
    s.emoji ? `emoji: ${s.emoji} per 100 words` : "no emoji",
  ];
  return bits.join("; ");
}
