// A Claude Code run's requests and tool calls, read from its transcript (~/.claude/projects/<cwd>/<session>.jsonl and
// its subagents/ folder) for the usage ledger. The stream reports each request's output tokens from its first chunk
// and omits some subagent requests; the transcript's counts add up to the run's total.
//
// What it reads:
//   api-request        a request starting (its timestamp); a retry starts another
//   assistant          a request's blocks, one entry each, sharing the message id; the last carries the final usage
//                      (output_tokens_details.thinking_tokens: the exact reasoning count, when it says)
//   user/tool_result   a tool call's result, by tool_use_id
//   system/compact_boundary   the conversation compacted: the next request starts from the summary
//   attachment         what Claude Code adds to the window besides messages: its prompt snapshot (the system prompt
//                      and the tool schemas it sends, prompt_snapshot), deferred-tool listings, hook output, the
//                      repo's instruction files, reminders. Read for the categories, never stored.
// Subagents: subagents/agent-<id>.jsonl, with agent-<id>.meta.json naming the tool call that started it (toolUseId).
// Claude Code's own model calls (a compaction's summary): subagents/<agent>/*.jsonl.record, a `model_call` attachment
// sent and one that came back with its usage (foldModelCalls).
//
// The categories (src/usage/categories.ts): each thread (the main one, each subagent's) carries what it has said so far,
// characters / 4 by category, until a compaction; a request's estimate is what its thread held when it started.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { nowMs } from "../../lib/time.ts";
import { program } from "../../policy/shell.ts";
import { blockTokens, type Category, type Cats, zeroCats } from "../../usage/categories.ts";
import type { Ledger, LedgerRequest, LedgerTool } from "../harness.ts";

type Entry = {
  type?: string;
  subtype?: string;
  timestamp?: string;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  /** The provider's request id, on an assistant line. */
  requestId?: string;
  message?: { id?: string; model?: string; usage?: Record<string, unknown>; content?: unknown };
  attachment?: Record<string, unknown>;
};
type Block = {
  type?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  is_error?: boolean;
  content?: unknown;
  text?: string;
  thinking?: string;
};

/** An ISO timestamp as epoch ms, NaN when it isn't one. */
const epochOf = (s: string): number => {
  try {
    return Temporal.Instant.from(s).epochMilliseconds;
  } catch {
    return Number.NaN;
  }
};
const chars = (v: unknown): number => (typeof v === "string" ? v.length : v == null ? 0 : JSON.stringify(v).length);
const est = (n: number) => Math.ceil(n / 4);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** The skill a tool call loads: `radar skill <name>`, a file under a `skills/<name>/` folder read with Read (or cat,
 *  head, sed on the shell), or Claude Code's own Skill tool. */
export function skillOf(tool: string, input: Record<string, unknown> | undefined): string | null {
  if (!input) return null;
  if (tool === "Bash" && typeof input.command === "string") {
    const m = /^\s*radar\s+skills?\s+([A-Za-z0-9._-]+)\s*$/.exec(input.command);
    if (m && !["list", "stats"].includes(m[1] as string)) return m[1] as string;
  }
  if (tool === "Skill") {
    const s = input.skill ?? input.name ?? input.command;
    return typeof s === "string" && s ? s.replace(/^\//, "").split(/\s/)[0] || null : null;
  }
  const path =
    tool === "Read"
      ? input.file_path
      : tool === "Bash" && typeof input.command === "string" && /^\s*(cat|head|sed|less|bat)\b/.test(input.command)
        ? input.command
        : null;
  if (typeof path !== "string") return null;
  return /(?:^|[/\s])skills\/([A-Za-z0-9._-]+)\//.exec(path)?.[1] ?? null;
}

/** Where an attachment's text goes, and how much of it the model sees; null for one that isn't in the window
 *  (bookkeeping: the deferred-tool record, a thinking drop). The prompt snapshot is read separately. */
function attachmentPart(a: Record<string, unknown>): { cat: Category; chars: number } | null {
  switch (a.type) {
    case "hook_success":
    case "hook_non_blocking_error":
    case "hook_blocking_error":
    case "hook_additional_context":
      return { cat: "injected", chars: chars(a.content ?? a.stdout) };
    case "instructions":
      return {
        cat: "injected",
        chars: (Array.isArray(a.files) ? a.files : []).reduce((n: number, f) => n + chars((f as { content?: unknown }).content), 0),
      };
    case "deferred_tools_delta":
      return { cat: "schemas", chars: chars(a.addedLines) + chars(a.surfacedDefinitions) };
    case "mcp_instructions_delta":
      return { cat: "system", chars: chars(a.addedBlocks) };
    case "skill_listing":
    case "invoked_skills":
      return { cat: "skills", chars: chars(a.content ?? a.skills) };
    case "queued_command":
      return { cat: "user", chars: chars(a.prompt ?? a.content) };
    case "file":
    case "edited_text_file":
    case "compact_file_reference":
      return { cat: "tools", chars: chars(a.content ?? a.snippet ?? a.filename) };
    case "deferred_tools_record":
    case "thinking_drop":
    case "prompt_snapshot":
    case "plan_mode_exit":
      return null;
    default:
      return { cat: "system", chars: chars(a.text ?? a.content ?? a) };
  }
}

type Req = Omit<LedgerRequest, "seq"> & {
  key: string;
  first: number;
  last: number;
  line: number;
  toolIds: string[];
  thinkChars: number;
  thinkTokens: number | null;
  textChars: number;
  callChars: number;
};
type Tool = Omit<LedgerTool, "requestSeq"> & { req: string; id: string };

/** One transcript file's requests and tool calls; `parentTool` for a subagent's. Lines that don't parse are skipped. */
export function foldLines(lines: string[], parentTool: string | null, file = "main"): { requests: Req[]; tools: Tool[] } {
  const reqs = new Map<string, Req>();
  const tools = new Map<string, Tool>();
  const starts: number[] = [];
  let lastTs = 0;
  let compacted = false;
  let lastLine = -1;
  // What the thread has said so far, by category (tokens), and the harness's prompt from its latest snapshot.
  let held = zeroCats();
  let snapshot = null as { system: number; schemas: number } | null;
  // Claude Code lists the tool schemas in a snapshot only when they change, and the first one it writes may not carry
  // them although the first request sent them: start from the first list it gives.
  const firstTools = lines.find((l) => l.includes('"prompt_snapshot"') && l.includes('"tools":['));
  let schemas0 = 0;
  if (firstTools)
    try {
      const a = (JSON.parse(firstTools) as Entry).attachment;
      if (Array.isArray(a?.tools)) schemas0 = (a.tools as unknown[]).reduce((n: number, t) => n + blockTokens(chars(t)), 0);
    } catch {}
  let current: Req | null = null;
  const carryOutput = (r: Req | null) => {
    // A finished request's output stays in the window: its thinking (exact when reported), text and call arguments.
    if (!r) return;
    held.reasoning += r.thinkTokens ?? est(r.thinkChars);
    held.answers += r.textChars ? est(r.textChars) + 4 : 0;
    held.tools += r.callChars ? est(r.callChars) + 4 : 0;
  };
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue;
    let e: Entry;
    try {
      e = JSON.parse(line) as Entry;
    } catch {
      continue;
    }
    lastLine = i;
    const ts = e.timestamp ? epochOf(e.timestamp) : Number.NaN;
    const at = Number.isFinite(ts) ? ts : lastTs;
    if (e.type === "api-request") starts.push(at);
    else if (e.type === "system" && e.subtype === "compact_boundary") {
      compacted = true;
      carryOutput(current);
      current = null;
      held = zeroCats();
    } else if (e.type === "attachment" && e.attachment) {
      const a = e.attachment;
      if (a.type === "prompt_snapshot") {
        const sys = chars((Array.isArray(a.systemPrompt) ? a.systemPrompt : []).join("\n")) + chars(a.cliPrefix);
        const tl = Array.isArray(a.tools) ? (a.tools as unknown[]).reduce((n: number, t) => n + blockTokens(chars(t)), 0) : null;
        snapshot = { system: blockTokens(sys), schemas: tl ?? snapshot?.schemas ?? schemas0 };
      } else {
        const p = attachmentPart(a);
        if (p?.chars) held[p.cat] += blockTokens(p.chars);
      }
    } else if (e.type === "assistant" && e.message?.id && e.message.model !== "<synthetic>") {
      const key = `${file}:${e.message.id}`;
      let r = reqs.get(key);
      if (!r) {
        carryOutput(current);
        // Its start: the last request started before its first block (an earlier one with no blocks was a retry).
        while (starts.length > 1 && (starts[1] as number) <= at) starts.shift();
        const start = starts.length && (starts[0] as number) <= at ? (starts.shift() as number) : lastTs || at;
        const window: Cats = { ...held, system: held.system + (snapshot?.system ?? 0), schemas: held.schemas + (snapshot?.schemas ?? 0) };
        r = {
          key,
          id: e.requestId ?? null,
          parentTool,
          at: start,
          first: at,
          last: at,
          ms: null,
          ttftMs: null,
          model: e.message.model ?? null,
          input: 0,
          cacheRead: 0,
          cacheWrite: 0,
          output: 0,
          tools: 0,
          compacted,
          est: window,
          gen: null,
          line: i,
          toolIds: [],
          thinkChars: 0,
          thinkTokens: null,
          textChars: 0,
          callChars: 0,
        };
        compacted = false;
        reqs.set(key, r);
        current = r;
      }
      r.last = at;
      r.line = i;
      if (!r.id && e.requestId) r.id = e.requestId;
      const u = e.message.usage ?? {};
      r.input = u.input_tokens != null ? num(u.input_tokens) : r.input;
      r.cacheRead = u.cache_read_input_tokens != null ? num(u.cache_read_input_tokens) : r.cacheRead;
      r.cacheWrite = u.cache_creation_input_tokens != null ? num(u.cache_creation_input_tokens) : r.cacheWrite;
      r.output = u.output_tokens != null ? num(u.output_tokens) : r.output;
      const details = u.output_tokens_details as { thinking_tokens?: unknown } | undefined;
      if (details && typeof details.thinking_tokens === "number") r.thinkTokens = details.thinking_tokens;
      for (const b of (Array.isArray(e.message.content) ? e.message.content : []) as Block[]) {
        if (b.type === "thinking" || b.type === "redacted_thinking") r.thinkChars += chars(b.thinking);
        else if (b.type === "text") r.textChars += chars(b.text);
        else if (b.type === "tool_use" && b.id && !tools.has(b.id)) {
          r.tools++;
          r.toolIds.push(b.id);
          r.callChars += chars(b.input) + chars(b.name);
          const cmd = typeof b.input?.command === "string" ? b.input.command : null;
          tools.set(b.id, {
            id: b.id,
            req: key,
            parentTool,
            tool: b.name ?? "?",
            program: cmd ? program(cmd) : null,
            at,
            ms: null,
            ok: null,
            argTokens: est(chars(b.input)),
            resultTokens: 0,
            skill: skillOf(b.name ?? "", b.input),
          });
        }
      }
    } else if (e.type === "user") {
      const content = e.message?.content;
      if (typeof content === "string") held[userCat(content, e)] += blockTokens(content.length);
      else if (Array.isArray(content)) {
        for (const b of content as Block[]) {
          if (b.type === "text" && typeof b.text === "string") {
            held[userCat(b.text, e)] += blockTokens(b.text.length);
            continue;
          }
          if (b.type !== "tool_result" || !b.tool_use_id) continue;
          const t = tools.get(b.tool_use_id);
          const n = chars(b.content);
          held[t?.skill ? "skills" : "tools"] += blockTokens(n);
          if (!t) continue;
          t.ms = Math.max(0, at - t.at);
          t.ok = b.is_error !== true;
          t.resultTokens = est(n);
        }
      }
    }
    if (Number.isFinite(ts)) lastTs = ts;
  }
  for (const r of reqs.values()) {
    r.ms = Math.max(0, r.last - r.at);
    r.ttftMs = Math.max(0, r.first - r.at);
    r.gen = {
      reasoning: r.thinkTokens ?? est(r.thinkChars),
      reasoningExact: r.thinkTokens != null,
      answers: r.textChars ? est(r.textChars) : 0,
      calls: r.callChars ? est(r.callChars) : 0,
    };
    // Settled once something follows its last block and every call it made has its result.
    r.settled = r.line < lastLine && r.toolIds.every((id) => tools.get(id)?.ok != null);
  }
  return { requests: [...reqs.values()], tools: [...tools.values()] };
}

/** A user message's category: the harness reporting a background task is a tool result; a compaction's summary and
 *  the person's (or the task's) words are the user's; Claude Code's meta lines are its own. */
function userCat(text: string, e: Entry): Category {
  if (/^\s*<task-notification>/.test(text)) return "tools";
  if (e.isMeta) return "system";
  return "user";
}

/** The requests in a record of Claude Code's own model calls (a compaction's summary): a `model_call` attachment with
 *  `sent` (the request, at its start) and one with `came` (its answer and final usage). Only answered calls count. */
export function foldModelCalls(lines: string[], file: string): Req[] {
  const out: Req[] = [];
  let sent: { at: number; model: string | null } | null = null;
  for (const [i, line] of lines.entries()) {
    let e: Entry;
    try {
      e = JSON.parse(line) as Entry;
    } catch {
      continue;
    }
    const a = e.attachment;
    if (e.type !== "attachment" || a?.type !== "model_call") continue;
    const at = e.timestamp ? epochOf(e.timestamp) : Number.NaN;
    if (!Number.isFinite(at)) continue;
    if (a.sent) {
      const model = (a.sent as { model?: unknown }).model;
      sent = { at, model: typeof model === "string" ? model : null };
      continue;
    }
    const came = a.came as { requestId?: string; usage?: Record<string, unknown> } | undefined;
    if (!came?.usage) continue;
    const u = came.usage;
    const start = sent?.at ?? at;
    out.push({
      key: `${file}:${came.requestId ?? i}`,
      id: came.requestId ?? null,
      parentTool: null,
      at: start,
      first: at,
      last: at,
      ms: at - start,
      ttftMs: null,
      model: sent?.model ?? null,
      input: num(u.input_tokens),
      cacheRead: num(u.cache_read_input_tokens),
      cacheWrite: num(u.cache_creation_input_tokens),
      output: num(u.output_tokens),
      tools: 0,
      compacted: false,
      est: null,
      gen: null,
      settled: true,
      line: i,
      toolIds: [],
      thinkChars: 0,
      thinkTokens: null,
      textChars: 0,
      callChars: 0,
    });
    sent = null;
  }
  return out;
}

/** Folds a session's transcript and its subagents' into one run's rows, numbered by when each request started.
 *  `idleMs`: a transcript untouched this long is finished, so its last request counts as settled too. */
export function foldTranscript(path: string, session: string, o: { idleMs?: number; now?: number } = {}): Ledger | null {
  if (!existsSync(path)) return null;
  const idle = (p: string) => o.idleMs != null && (o.now ?? nowMs()) - statSync(p).mtimeMs >= o.idleMs;
  const parts = [{ ...foldLines(readFileSync(path, "utf8").split("\n"), null), idle: idle(path) }];
  const sub = join(path.replace(/\.jsonl$/, ""), "subagents");
  if (existsSync(sub))
    for (const f of readdirSync(sub)
      .filter((n) => n.endsWith(".jsonl"))
      .sort()) {
      let parent: string | null = null;
      try {
        parent =
          (JSON.parse(readFileSync(join(sub, f.replace(/\.jsonl$/, ".meta.json")), "utf8")) as { toolUseId?: string }).toolUseId ?? null;
      } catch {}
      parts.push({ ...foldLines(readFileSync(join(sub, f), "utf8").split("\n"), parent, f), idle: idle(join(sub, f)) });
    }
  if (existsSync(sub))
    for (const d of readdirSync(sub, { withFileTypes: true }).filter((x) => x.isDirectory()))
      for (const f of readdirSync(join(sub, d.name))
        .filter((n) => n.endsWith(".jsonl.record"))
        .sort())
        parts.push({
          requests: foldModelCalls(readFileSync(join(sub, d.name, f), "utf8").split("\n"), `${d.name}/${f}`),
          tools: [],
          idle: false,
        });
  for (const p of parts) if (p.idle) for (const r of p.requests) r.settled = true;
  const reqs = parts.flatMap((p) => p.requests).sort((a, b) => a.at - b.at || a.first - b.first);
  const seqOf = new Map(reqs.map((r, i) => [r.key, i + 1]));
  return {
    session,
    requests: reqs.map(({ key, first, last, line, toolIds, thinkChars, thinkTokens, textChars, callChars, ...r }) => ({
      ...r,
      seq: seqOf.get(key) as number,
    })),
    tools: parts
      .flatMap((p) => p.tools)
      .sort((a, b) => a.at - b.at)
      .map(({ id, req, ...t }) => ({ ...t, requestSeq: seqOf.get(req) ?? null })),
  };
}
