// What a model request's window held, by category: the provider reports the total exactly, the split is estimated at
// a fixed density (characters / 4, plus a few tokens per block) from the transcript the ledger already folds, and then
// scaled so the categories add up to exactly what the provider reported (the method of dsh-context's anchoredParts:
// exact totals, estimated shares, leftovers from rounding to the largest). Nothing here is stored but the integers.
//
// The categories, in this order everywhere:
//   system     the harness's own system prompt (Claude Code's, from its prompt snapshot), its reminders and MCP notes
//   schemas    the harness's tool schemas and deferred-tool listings
//   injected   Radar's compiled prompt (every section but the task and skills), the repo's instructions files the
//              harness loads (CLAUDE.md), and what Radar's hooks add mid-run (news, rulings)
//   skills     the skills section of Radar's prompt and skill files read on demand
//   user       the task (a worker's brief, acceptance and handoff) or the person's messages (Radar's own session),
//              and a compaction's summary
//   tools      tool calls: their arguments and their results
//   reasoning  thinking carried in the window; for output, the thinking tokens the provider reports
//   answers    the agent's text
// The list and the c_* column each is stored in live with the requests table (src/data/tables/requests.ts).
import { CAT_COL, CATEGORIES, type Category } from "../data/tables/requests.ts";

export { CAT_COL, CATEGORIES, type Category };
export type Cats = Record<Category, number>;

export const CATEGORY_LABEL: Record<Category, string> = {
  system: "System prompt",
  schemas: "Tool schemas",
  injected: "Injected context",
  skills: "Skill injections",
  user: "User messages",
  tools: "Tool calls",
  reasoning: "Reasoning",
  answers: "Answers",
};
export const CHARS_PER_TOKEN = 4;
/** What each block costs beyond its characters (role markers, block framing): dsh-context's 4. */
export const BLOCK_OVERHEAD = 4;
/** Estimated tokens of one block of `chars` characters (0 for an empty one). */
export const blockTokens = (chars: number) => (chars > 0 ? Math.ceil(chars / CHARS_PER_TOKEN) + BLOCK_OVERHEAD : 0);

export const zeroCats = (): Cats => ({ system: 0, schemas: 0, injected: 0, skills: 0, user: 0, tools: 0, reasoning: 0, answers: 0 });
export const sumCats = (c: Cats) => CATEGORIES.reduce((a, k) => a + (c[k] ?? 0), 0);

/** Scales estimates to `target` exactly: each rounded, the rounding's leftover to the largest. All zero estimates put
 *  the whole target nowhere (an empty split), so the caller can tell "unknown" from a split. */
export function anchor(raw: Cats, target: number): Cats {
  const out = zeroCats();
  const total = sumCats(raw);
  if (target <= 0 || total <= 0) return out;
  let assigned = 0;
  let largest: Category = CATEGORIES[0];
  for (const k of CATEGORIES) {
    out[k] = Math.max(0, Math.round((raw[k] * target) / total));
    assigned += out[k];
    if (raw[k] > raw[largest]) largest = k;
  }
  out[largest] = Math.max(0, out[largest] + target - assigned);
  // A leftover bigger than the largest share (it can't be with these weights, but never let a share go negative).
  const drift = sumCats(out) - target;
  if (drift !== 0)
    for (const k of CATEGORIES)
      if (out[k] >= drift) {
        out[k] -= drift;
        break;
      }
  return out;
}

/** A request's output, split: reasoning is the provider's thinking count when it reports one (exact), else estimated;
 *  the rest goes to answers and tool-call arguments in proportion to their characters. Sums to `output`. */
export function splitOutput(
  output: number,
  gen: { reasoning: number; reasoningExact: boolean; answers: number; calls: number },
): { reasoning: number; answers: number; calls: number } {
  if (output <= 0) return { reasoning: 0, answers: 0, calls: 0 };
  const est = gen.reasoning + gen.answers + gen.calls;
  const reasoning = gen.reasoningExact ? Math.min(output, gen.reasoning) : est > 0 ? Math.round((output * gen.reasoning) / est) : 0;
  const rest = output - reasoning;
  const visible = gen.answers + gen.calls;
  const answers = visible > 0 ? Math.round((rest * gen.answers) / visible) : rest;
  return { reasoning, answers, calls: rest - answers };
}

/** Radar's part of a run's starting context (run_context): the sections in the system prompt, the skills section, and
 *  the sections it puts in the first message beside the task (memory, how to work, a repo's PR guide). */
export type RadarPart = { system: number; skills: number; firstMessage: number };
/** Sections of the first message that are the task itself (User messages); every other first-message section is Radar's. */
const TASK_SECTIONS = new Set(["task"]);
/** Sections that go in the system prompt (src/context/compile.ts); anything else was in the first message. */
const SYSTEM_SECTIONS = new Set(["soul", "persona", "voice", "stance", "person", "role", "rules", "skills", "operating", "state", "gaps"]);
export function radarPart(sections: { section: string; tokens: number }[]): RadarPart {
  const p: RadarPart = { system: 0, skills: 0, firstMessage: 0 };
  for (const s of sections) {
    if (s.section === "skills") p.skills += s.tokens;
    else if (SYSTEM_SECTIONS.has(s.section)) p.system += s.tokens;
    else if (!TASK_SECTIONS.has(s.section)) p.firstMessage += s.tokens;
  }
  return p;
}

/** One request as the categorizer needs it: the thread it's in, its window, and what the transcript says it held. */
export type CatInput = { parentTool: string | null; context: number; compacted: boolean; est: Cats | null };

/** Each request's window by category, scaled to its `context` exactly; null where the fold made no estimate.
 *  - Radar's prompt rides inside the harness's system prompt and the first message: those tokens move to Injected
 *    context and Skill injections (the main thread only, and the first message only until a compaction drops it).
 *  - A transcript that doesn't say what the harness's own prompt and tools were (no snapshot): what the first request
 *    of a thread held beyond everything else is the harness's part, carried as System prompt (the two can't be told
 *    apart then), so it isn't spread over the conversation by the scaling. */
export function categorize(reqs: CatInput[], radar: RadarPart | null | ((i: number) => RadarPart | null)): (Cats | null)[] {
  const threads = new Map<string, { base: number | null; firstGone: boolean }>();
  return reqs.map((r, i) => {
    const part = typeof radar === "function" ? radar(i) : radar;
    if (!r.est) return null;
    const key = r.parentTool ?? "";
    let th = threads.get(key);
    if (!th) threads.set(key, (th = { base: null, firstGone: false }));
    if (r.compacted) th.firstGone = true;
    const c: Cats = { ...r.est };
    const mine = r.parentTool == null && part ? part : null;
    if (mine) {
      // Radar's system sections are inside the harness's system prompt when the harness reported it.
      const sys = mine.system + mine.skills;
      if (c.system > 0 && sys > 0) {
        const moved = Math.min(c.system, sys);
        const f = moved / sys;
        c.system -= moved;
        c.injected += mine.system * f;
        c.skills += mine.skills * f;
      } else {
        c.injected += mine.system;
        c.skills += mine.skills;
      }
      if (!th.firstGone && mine.firstMessage > 0) {
        const moved = Math.min(c.user, mine.firstMessage);
        c.user -= moved;
        c.injected += moved;
      }
    }
    if (r.est.system === 0 && r.est.schemas === 0) {
      // No snapshot: the harness's part is what the thread's first request held beyond the rest.
      if (th.base == null) th.base = Math.max(0, r.context - sumCats(c));
      c.system += th.base;
    }
    return anchor(c, r.context);
  });
}
