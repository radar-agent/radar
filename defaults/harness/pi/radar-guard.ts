// Radar's guard for pi. It holds no rules: every tool call and every typed prompt goes to `radar hook …`, the same
// entry point Claude Code's hooks call, and pi does what it says. Loaded with `pi --extension <this file>`.
// For the lead it also delivers news (`radar hook stop`): when a run settles, and every few seconds while idle, it
// asks, and sends what's waiting into the session, starting a turn. pi can do from here what Claude Code and Codex
// can't: wake an idle session without anything typed into its tab.
// RADAR_HOOK_CMD (set by Radar when it starts pi) is how to run radar.
import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

type HookReply = { block?: boolean; reason?: string; text?: string; steer?: string };

/** How long radar has to answer before the call is refused. Set only by whoever starts pi (the tests shorten it); a
 *  shorter wait only refuses more. */
const timeoutMs = () => Number(process.env.RADAR_HOOK_TIMEOUT_MS) || 15_000;

function ask(event: "pre-tool" | "prompt", payload: unknown): HookReply {
  const cmd = process.env.RADAR_HOOK_CMD;
  if (!cmd)
    return { block: true, reason: "RADAR_HOOK_CMD isn't set: this pi wasn't started by Radar, so Radar can't vouch for tool calls" };
  try {
    const out = execFileSync("sh", ["-c", `${cmd} hook ${event} --harness pi`], {
      input: JSON.stringify(payload),
      encoding: "utf8",
      timeout: timeoutMs(),
    });
    return out.trim() ? (JSON.parse(out) as HookReply) : {};
  } catch (e) {
    // Fail closed: if the policy can't be asked, the call doesn't run.
    return { block: true, reason: `radar's policy check failed: ${(e as Error).message.split("\n")[0]}` };
  }
}

/** Tells radar something it needn't answer, without blocking pi; nothing on any failure. */
function tell(event: "post-tool", payload: unknown): void {
  const cmd = process.env.RADAR_HOOK_CMD;
  if (!cmd) return;
  const child = execFile("sh", ["-c", `${cmd} hook ${event} --harness pi`], { encoding: "utf8", timeout: 15_000 }, () => {});
  child.stdin?.on("error", () => {});
  child.stdin?.end(JSON.stringify(payload));
}

/** The lead's news, asked without blocking pi (the idle check runs every few seconds); nothing on any failure. */
function news(idle: boolean): Promise<string> {
  const cmd = process.env.RADAR_HOOK_CMD;
  if (!cmd) return Promise.resolve("");
  return new Promise((resolve) => {
    const child = execFile("sh", ["-c", `${cmd} hook stop --harness pi`], { encoding: "utf8", timeout: 15_000 }, (err, out) => {
      if (err) return resolve("");
      try {
        resolve(((out.trim() ? JSON.parse(out) : {}) as HookReply).text ?? "");
      } catch {
        resolve("");
      }
    });
    // radar may answer without reading what's sent (or not start at all): a closed pipe isn't a crash.
    child.stdin?.on("error", () => {});
    child.stdin?.end(JSON.stringify({ idle }));
  });
}

/** A one-shot run's shaped reply (RADAR_REPLY_SCHEMA, a JSON Schema file): a tool pi holds to the schema, telling the
 *  model what's wrong until it fits, that ends the run when called. Radar reads its arguments from pi's event stream
 *  (src/harness/pi/index.ts: PI_REPLY_TOOL). */
// biome-ignore lint/suspicious/noExplicitAny: pi's ExtensionAPI isn't a dependency of Radar.
function replyTool(pi: any): void {
  const file = process.env.RADAR_REPLY_SCHEMA;
  if (!file) return;
  pi.registerTool({
    name: "submit_reply",
    label: "Submit reply",
    description: "Give your answer. Call this once, when you're done; it ends your run. Your answer is its arguments, not text.",
    parameters: JSON.parse(readFileSync(file, "utf8")),
    async execute() {
      return { content: [{ type: "text", text: "Received." }], details: {}, terminate: true };
    },
  });
}

// biome-ignore lint/suspicious/noExplicitAny: pi's ExtensionAPI isn't a dependency of Radar.
export default function (pi: any) {
  replyTool(pi);
  pi.on("tool_call", async (event: { toolName: string; input: Record<string, unknown> }, ctx: { cwd?: string }) => {
    const r = ask("pre-tool", { tool: event.toolName, input: event.input, cwd: ctx?.cwd ?? process.cwd() });
    if (r.block) return { block: true, reason: r.reason ?? "blocked by Radar's policy" };
    // A message for this worker (radar tell): delivered after this turn's tool calls, as if typed.
    if (r.steer) pi.sendUserMessage(r.steer, { deliverAs: "steer" });
    return undefined;
  });

  // A worker's call came back: Radar's silence watchdog stops waiting on it (a long build is in flight, not hung).
  // Told without waiting: nothing is answered, and the agent shouldn't pause for it.
  if (process.env.RADAR_TICKET)
    pi.on("tool_result", async (event: { toolName: string; input: Record<string, unknown> }, ctx: { cwd?: string }) => {
      tell("post-tool", { tool: event.toolName, input: event.input, cwd: ctx?.cwd ?? process.cwd() });
      return undefined;
    });

  pi.on("input", async (event: { text: string; source?: string }) => {
    if (event.source === "extension") return undefined;
    const r = ask("prompt", { prompt: event.text });
    return r.text ? { action: "transform", text: `${event.text}\n\n${r.text}` } : undefined;
  });

  // The lead's news. Workers and other roles don't ask: radar would answer them with nothing anyway.
  if ((process.env.RADAR_ROLE || "lead") !== "lead" || process.env.RADAR_TICKET) return;
  // biome-ignore lint/suspicious/noExplicitAny: pi's context type isn't a dependency of Radar.
  let session: any = null;
  let asking = false;
  const deliver = async (idle: boolean) => {
    if (asking) return;
    asking = true;
    const text = await news(idle).finally(() => {
      asking = false;
    });
    // Still idle when the answer came? Otherwise it waits in pi's queue for the run to finish.
    if (text) pi.sendMessage({ customType: "radar-news", content: text, display: true }, { triggerTurn: true, deliverAs: "followUp" });
  };
  pi.on("session_start", async (_e: unknown, ctx: unknown) => {
    session = ctx;
  });
  pi.on("agent_settled", async (e: { aborted?: boolean }) => {
    if (!e?.aborted) void deliver(false); // stopped with Escape: the person is steering, don't start a turn on them
  });
  const timer = setInterval(() => {
    if (session?.isIdle?.() && !session?.hasPendingMessages?.()) void deliver(true);
  }, 10_000);
  timer.unref?.();
  pi.on("session_shutdown", async () => clearInterval(timer));
}
