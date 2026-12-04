// Radar's pi extension (defaults/harness/pi/radar-guard.ts), driven with a stand-in for pi: for the lead it asks
// `radar hook stop` when a run settles and while idle, and sends what comes back into the session itself, starting a
// turn. That's how a pi lead hears news with nothing typed into its tab. For every role it sends each tool call to
// `radar hook pre-tool`, refuses the call when radar can't answer, and steers a waiting message (radar tell) in.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

type Handler = (e: unknown, ctx?: unknown) => Promise<unknown>;
const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

async function load(env: Record<string, string | undefined>) {
  Object.assign(process.env, env);
  for (const k of Object.keys(env)) if (env[k] === undefined) delete process.env[k];
  const on = new Map<string, Handler>();
  const sent: { content: string; opts: unknown }[] = [];
  const steered: { text: string; opts: unknown }[] = [];
  const pi = {
    on: (name: string, h: Handler) => void on.set(name, h),
    sendMessage: (m: { content: string }, opts: unknown) => void sent.push({ content: m.content, opts }),
    sendUserMessage: (text: string, opts: unknown) => void steered.push({ text, opts }),
  };
  const mod = await import(`../defaults/harness/pi/radar-guard.ts?${Math.random()}`);
  mod.default(pi);
  return { on, sent, steered };
}

/** A radar that answers every hook with `reply`. */
/** Answers like radar does, after reading the call it's given: one that exits unread can close the pipe before the
 *  guard has written it (EPIPE), which the guard rightly refuses. */
const fakeRadar = (reply: object) => `cat >/dev/null; printf '%s' '${JSON.stringify(reply)}'; true`;
const until = async (f: () => boolean) => {
  for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 20));
};

test("a pi lead is sent its news when a run settles, starting a turn; not when the person stopped it", async () => {
  const { on, sent } = await load({
    RADAR_ROLE: "lead",
    RADAR_TICKET: undefined,
    RADAR_HOOK_CMD: fakeRadar({ text: "[news] Came in while you worked:\n- rd-x finished" }),
  });
  await on.get("session_start")?.({}, { isIdle: () => true, hasPendingMessages: () => false });
  await on.get("agent_settled")?.({ aborted: true });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(sent.length, 0, "stopped with Escape: the person is steering");
  await on.get("agent_settled")?.({ aborted: false });
  await until(() => sent.length > 0);
  assert.equal(sent.length, 1);
  assert.match(sent[0]?.content ?? "", /rd-x finished/);
  assert.deepEqual(sent[0]?.opts, { triggerTurn: true, deliverAs: "followUp" });
  await on.get("session_shutdown")?.({});
});

test("nothing waiting sends nothing; a worker's pi doesn't ask at all", async () => {
  const quiet = await load({ RADAR_ROLE: "lead", RADAR_TICKET: undefined, RADAR_HOOK_CMD: fakeRadar({}) });
  await quiet.on.get("agent_settled")?.({ aborted: false });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(quiet.sent.length, 0);
  await quiet.on.get("session_shutdown")?.({});
  const worker = await load({ RADAR_ROLE: "coder", RADAR_TICKET: "rd-aaaaaa", RADAR_HOOK_CMD: fakeRadar({ text: "x" }) });
  assert.equal(worker.on.has("agent_settled"), false, "only the lead listens");
  assert.equal(worker.on.has("tool_call"), true, "the guard itself is there");
});

const call = { toolName: "bash", input: { command: "ls" } };
type Ruling = { block?: boolean; reason?: string } | undefined;

test("the guard fails closed: no way to reach radar, radar failing, an answer it can't read, or none in time, and the call is refused", async () => {
  const cases: [string, Record<string, string | undefined>, RegExp][] = [
    ["not started by Radar", { RADAR_HOOK_CMD: undefined }, /RADAR_HOOK_CMD isn't set/],
    ["radar can't run", { RADAR_HOOK_CMD: "'/nonexistent/node' '/nonexistent/radar.js'" }, /policy check failed/],
    ["radar errors", { RADAR_HOOK_CMD: "echo boom >&2; exit 1; true" }, /policy check failed/],
    ["an answer that isn't JSON", { RADAR_HOOK_CMD: "echo 'allow it'; true" }, /policy check failed/],
    ["no answer in time", { RADAR_HOOK_CMD: "sleep 5; true", RADAR_HOOK_TIMEOUT_MS: "300" }, /policy check failed/],
  ];
  for (const [what, env, reason] of cases) {
    const { on, steered } = await load({ RADAR_ROLE: "coder", RADAR_TICKET: "rd-aaaaaa", RADAR_HOOK_TIMEOUT_MS: undefined, ...env });
    const r = (await on.get("tool_call")?.(call, { cwd: "/tmp" })) as Ruling;
    assert.equal(r?.block, true, what);
    assert.match(r?.reason ?? "", reason, what);
    assert.equal(steered.length, 0, what);
  }
});

test("a refusal carries radar's reason; an allowed call runs, and a message for the worker is steered in after it", async () => {
  const refused = await load({
    RADAR_ROLE: "coder",
    RADAR_TICKET: "rd-aaaaaa",
    RADAR_HOOK_CMD: fakeRadar({ block: true, reason: "a worker pushes through radar, not git push" }),
  });
  assert.deepEqual(await refused.on.get("tool_call")?.(call, {}), { block: true, reason: "a worker pushes through radar, not git push" });
  const quiet = await load({ RADAR_ROLE: "coder", RADAR_TICKET: "rd-aaaaaa", RADAR_HOOK_CMD: "cat >/dev/null; true" });
  assert.equal(await quiet.on.get("tool_call")?.(call, {}), undefined, "radar said nothing: the call runs");
  assert.equal(quiet.steered.length, 0);
  const told = await load({
    RADAR_ROLE: "coder",
    RADAR_TICKET: "rd-aaaaaa",
    RADAR_HOOK_CMD: fakeRadar({ steer: "A message for you while you work:\n- From the lead: use packages/ui" }),
  });
  assert.equal(await told.on.get("tool_call")?.(call, {}), undefined, "the call itself runs");
  assert.deepEqual(told.steered, [
    { text: "A message for you while you work:\n- From the lead: use packages/ui", opts: { deliverAs: "steer" } },
  ]);
});

test("a worker's pi tells radar each call that came back (post-tool), so a long build reads as in flight; a lead's doesn't", async () => {
  const dir = mkdtempSync(join(tmpdir(), "radar-guard-"));
  const out = join(dir, "post-tool.json");
  const worker = await load({ RADAR_ROLE: "coder", RADAR_TICKET: "rd-aaaaaa", RADAR_HOOK_CMD: `cat > ${out}; true #` });
  assert.equal(await worker.on.get("tool_result")?.({ toolName: "bash", input: { command: "pnpm test" } }, { cwd: "/tmp" }), undefined);
  await until(() => existsSync(out) && readFileSync(out, "utf8").length > 0);
  assert.deepEqual(JSON.parse(readFileSync(out, "utf8")), { tool: "bash", input: { command: "pnpm test" }, cwd: "/tmp" });
  const lead = await load({ RADAR_ROLE: "lead", RADAR_TICKET: undefined, RADAR_HOOK_CMD: fakeRadar({}) });
  assert.equal(lead.on.has("tool_result"), false);
  await lead.on.get("session_shutdown")?.({});
});
