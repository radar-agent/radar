// Prose is written one line per paragraph: the screen it's read on (a phone, GitHub, Linear, an email client, a
// terminal) wraps it to its own width. A line break written inside a sentence shows there as a break mid-sentence.

/** A line that keeps its own line: blank, a list item, a heading, a quote, a table row, a fence, indented code, or
 *  columns lined up with runs of spaces or split by " | " (pasted command output). */
const STRUCTURE = /^\s*$|^\s*(?:[-*+]\s|\d+[.)]\s|#|>|\||```|~~~)|^(?: {4}|\t)|\S {3,}\S| \| /;
/** A line that ends mid-sentence, and one that carries a sentence on: both must hold for the break to go. */
const RUNS_ON = /[a-z,]$/;
const CARRIES_ON = /^[a-z(`]/;

/** `text` with each line break inside a sentence made a space: where a line ends mid-sentence (a lowercase letter or
 *  a comma) and the next carries it on (lowercase, a parenthesis or a code span). Code blocks, lists,
 *  headings, quotes, tables and a line ending a sentence or a sign-off ("Thanks,\nSam") keep their lines. */
export function unwrapProse(text: string): string {
  if (!text.includes("\n")) return text;
  const out: string[] = [];
  let fence: string | null = null;
  let joinable = false;
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const opens = /^\s*(```|~~~)/.exec(line)?.[1];
    if (fence) {
      out.push(line);
      if (opens === fence) fence = null;
      joinable = false;
      continue;
    }
    if (opens) {
      fence = opens;
      out.push(line);
      joinable = false;
      continue;
    }
    const prev = out.at(-1);
    if (joinable && prev !== undefined && RUNS_ON.test(prev.trimEnd()) && !STRUCTURE.test(line) && CARRIES_ON.test(line.trim()))
      out[out.length - 1] = `${prev.trimEnd()} ${line.trim()}`;
    else out.push(line);
    // A list item's own wrapped lines join it; a heading, table row, quote or indented code line takes nothing.
    joinable = !/^\s*$|^\s*(?:#|>|\|)|^(?: {4}|\t)|\S {3,}\S| \| /.test(out.at(-1) as string);
  }
  return out.join("\n");
}
