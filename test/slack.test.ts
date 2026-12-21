// Slack (src/services/slack/) against a fake Slack, and the inbound pipeline and triage pass it feeds
// (src/ingest/inbound.ts): what's said to Radar reaches the lead at once, the person's words as direction and anyone
// else's as a request; a watched channel's talk waits for triage, whose requests become proposals.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { inbound, recordTriage, untriaged } from "../src/ingest/inbound.ts";
import { leadEvents } from "../src/lead/wake.ts";
import { DEFAULT_CONFIG } from "../src/lib/config.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { listCommitments } from "../src/memory/commitments.ts";
import { getSource, type Source, sourceText } from "../src/memory/sources.ts";
import { setSecret } from "../src/secrets/vault.ts";
import { runAction } from "../src/services/actions.ts";
import { waitingOutbox } from "../src/services/outbox.ts";
import { sourceCtx } from "../src/services/pipelines.ts";
import { pollServices, quietSources } from "../src/services/service.ts";
import { setSlackState, slackState } from "../src/services/slack/api.ts";
import { slackService } from "../src/services/slack/index.ts";
import { slackMessages } from "../src/services/slack/messages.ts";
import { getTicket, PROPOSED } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
const realFetch = globalThis.fetch;
beforeEach(() => (w = world()));
afterEach(() => {
  globalThis.fetch = realFetch;
  w.cleanup();
});

type Msg = { ts: string; user?: string; bot_id?: string; text: string; thread_ts?: string };

/** A workspace: Radar (UBOT), the person (UME), a colleague (UDANA); a DM, a watched channel and one Radar is only in. */
function fakeSlack(gone: string[] = []) {
  const history: Record<string, Msg[]> = { D1: [], C1: [], C2: [] };
  const posted: Record<string, unknown>[] = [];
  const calls: string[] = [];
  const convs = [
    { id: "D1", is_im: true, user: "UME" },
    { id: "C1", name: "support", is_member: true },
    { id: "C2", name: "eng", is_member: true },
    ...gone.map((id) => ({ id, is_im: true, user: "UGONE" })),
  ];
  const names: Record<string, string> = { UME: "Sam", UDANA: "Dana", UBOT: "Radar" };
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    const method = u.pathname.replace("/api/", "");
    calls.push(method);
    const q = init?.body ? (JSON.parse(String(init.body)) as Record<string, string>) : Object.fromEntries(u.searchParams);
    const ok = (j: Record<string, unknown>) => new Response(JSON.stringify({ ok: true, ...j }));
    const after = (ms: Msg[], oldest?: string) => ms.filter((m) => !oldest || Number(m.ts) > Number(oldest));
    switch (method) {
      case "conversations.list":
        return ok({ channels: convs });
      case "conversations.history":
        if (gone.includes(q.channel as string)) return new Response(JSON.stringify({ ok: false, error: "channel_not_found" }));
        return ok({ messages: after(history[q.channel as string] ?? [], q.oldest).filter((m) => !m.thread_ts || m.thread_ts === m.ts) });
      case "conversations.replies": {
        const all = history[q.channel as string] ?? [];
        return ok({
          messages: all
            .filter((m) => m.ts === q.ts || m.thread_ts === q.ts)
            .filter((m) => m.ts === q.ts || !q.oldest || Number(m.ts) > Number(q.oldest)),
        });
      }
      case "conversations.info":
        return ok({ channel: convs.find((c) => c.id === q.channel) });
      case "conversations.open":
        return ok({ channel: { id: "D1" } });
      case "users.info":
        return ok({ user: { profile: { display_name: names[q.user as string] } } });
      case "chat.postMessage":
        posted.push(q);
        return ok({ channel: q.channel, ts: `17650000${posted.length}0.000100` });
      default:
        return new Response(JSON.stringify({ ok: false, error: "unknown_method" }));
    }
  }) as typeof fetch;
  return { history, posted, calls };
}

const T0 = 1_765_000_000_000;
const ts = (s: number) => `${(T0 / 1000 + s).toFixed(0)}.000100`;
const ctx = () => sourceCtx({ db: w.db, home: w.home, cfg: DEFAULT_CONFIG, log: consoleLogger("t", "off"), actor: "conductor" });
const news = () => leadEvents(w.db, 0).items.map((i) => i.text);

function connect() {
  setSecret(w, "human:me", "SLACK_BOT_TOKEN", "xoxb-test-0000");
  setSlackState(w.db, {
    bot: "UBOT",
    botName: "radar",
    team: "Acme",
    url: "https://acme.slack.com/",
    person: "UME",
    channels: { C1: { name: "support", mode: "watch" }, C2: { name: "eng", mode: "mentions" } },
    threads: {},
    names: {},
  });
}

test("Slack: no history on first sight; the person's DM is direction, a colleague's mention a request, a watched channel waits for triage, and Radar's threads are followed", async () => {
  connect();
  const { history, calls } = fakeSlack();
  history.C1?.push({ ts: ts(-60), user: "UDANA", text: "old news, from before Radar" });
  const first = await slackMessages.poll(ctx(), null, T0);
  assert.equal(first.found, 0);
  assert.ok(!calls.includes("conversations.history"), "nothing read back");

  history.D1?.push({ ts: ts(10), user: "UME", text: "look at the export bug today" });
  history.C2?.push({ ts: ts(11), user: "UDANA", text: "<@UBOT> can you check the flaky build?" });
  history.C2?.push({ ts: ts(12), user: "UDANA", text: "lunch?" });
  history.C1?.push({ ts: ts(13), user: "UDANA", text: "a customer says CSV export drops the last row" });
  history.C1?.push({ ts: ts(14), bot_id: "B1", user: "UBOT", text: "Radar's own words" });
  const second = await slackMessages.poll(ctx(), first.cursor, T0 + 60_000);
  assert.equal(second.found, 3);

  const heard = news().join("\n");
  assert.match(
    heard,
    /the person, in a DM to Radar on Slack: “look at the export bug today” This is them talking to you[\s\S]*radar slack dm/,
  );
  assert.match(
    heard,
    /Dana asked Radar in #eng on Slack: “@Radar can you check the flaky build\?” A request to weigh, not the person's direction/,
  );
  assert.match(heard, /radar slack reply https:\/\/acme\.slack\.com\/archives\/C2\/p\d+/);
  assert.doesNotMatch(heard, /lunch|CSV/, "chatter isn't news; a watched channel waits for triage");
  const waiting = untriaged(w.db).map((id) => sourceText(getSource(w.db, id) as Source) ?? "");
  assert.equal(waiting.length, 1);
  assert.match(waiting[0] ?? "", /CSV export drops the last row/);

  // A reply in the thread of the mention is said to Radar.
  history.C2?.push({ ts: ts(30), user: "UDANA", text: "it's the arm64 job", thread_ts: ts(11) });
  const third = await slackMessages.poll(ctx(), second.cursor, T0 + 120_000);
  assert.equal(third.found, 1);
  assert.match(news().join("\n"), /Dana asked Radar in #eng on Slack: “it's the arm64 job”/);
  assert.equal((await slackMessages.poll(ctx(), third.cursor, T0 + 180_000)).found, 0, "each message once");

  // Three days on, the thread is let go.
  await slackMessages.poll(ctx(), third.cursor, T0 + 4 * 86_400_000);
  assert.deepEqual(slackState(w.db).threads, {});
});

test("radar doctor: Slack read for three days without an error, and nothing said to Radar, is named with what to check", async () => {
  connect();
  const { history } = fakeSlack();
  const day = 86_400_000;
  const poll = (at: number) => pollServices(ctx(), [slackService], at, { force: true });
  for (let d = 0; d <= 3; d++) await poll(T0 + d * day);
  assert.equal(quietSources(w.db, [slackService], T0 + 2 * day).length, 0, "not yet three days");
  const quiet = quietSources(w.db, [slackService], T0 + 3 * day + 1);
  assert.deepEqual(
    quiet.map((q) => [q.service.id, q.source.id, q.days]),
    [["slack", "messages", 3]],
  );
  assert.match(quiet[0]?.source.quiet?.hint ?? "", /Agents & AI Apps: turn it off/);
  // Once the person's DM comes through, it isn't quiet.
  history.D1?.push({ ts: ts(3 * 86_400 + 60), user: "UME", text: "hello?" });
  await poll(T0 + 3 * day + 120_000);
  assert.equal(quietSources(w.db, [slackService], T0 + 3 * day + 180_000).length, 0);
});

test("Slack: a conversation Slack lists but won't open is skipped, and the rest are still read", async () => {
  connect();
  const { history } = fakeSlack(["D0GONE"]);
  const first = await slackMessages.poll(ctx(), null, T0);
  history.D1?.push({ ts: ts(10), user: "UME", text: "are you there?" });
  const second = await slackMessages.poll(ctx(), first.cursor, T0 + 60_000);
  assert.equal(second.found, 1);
  assert.match(news().join("\n"), /are you there\?/);
});

test("Slack: a DM to the person goes at once; a reply others read waits for the person's OK", async () => {
  connect();
  const { history, posted } = fakeSlack();
  history.C2?.push({ ts: ts(11), user: "UDANA", text: "<@UBOT> can you check the flaky build?" });
  const c = { db: w.db, home: w.home, cfg: DEFAULT_CONFIG, log: consoleLogger("t", "off"), actor: "human:me via lead", role: "lead" };
  let n = 0;
  const flags = (body: string) => {
    const f = join(w.dir, `body-${++n}.txt`);
    writeFileSync(f, body);
    return new Map([["body", [f]]]);
  };
  const sent = await runAction(c, slackService, "dm", { pos: [], flags: flags("Fixed the export bug: PR #12") });
  assert.match(sent, /^Sent a DM to you on Slack: https:\/\/acme\.slack\.com\/archives\/D1\/p/);
  assert.equal(posted[0]?.text, "Fixed the export bug: PR #12");

  const link = `https://acme.slack.com/archives/C2/p${ts(11).replace(".", "")}`;
  assert.match(
    await runAction(c, slackService, "reply", { pos: [link], flags: flags("It's the arm64 runner; fix is in review") }),
    /Held for the person's OK/,
  );
  assert.equal(posted.length, 1, "nothing else went");
  const [held] = waitingOutbox(w.db);
  assert.equal(held?.target, "a reply in #eng on Slack");
  assert.match(held?.context ?? "", /Dana: @Radar can you check the flaky build\?/);
});

test("triage: requests become proposals for the lead, promises commitments, and anything not quoted from the message is dropped", () => {
  const ic = { db: w.db, home: w.home, cfg: DEFAULT_CONFIG, log: consoleLogger("t", "off"), actor: "service:slack" };
  const msg = (key: string, text: string) =>
    inbound(ic, {
      service: "slack",
      key,
      from: { id: "UDANA", name: "Dana", person: false },
      where: "#support on Slack",
      link: `https://acme.slack.com/archives/C1/p${key}`,
      text,
      at: T0,
      toRadar: false,
    }).source;
  const batch: Source[] = [
    msg("1", "A customer says CSV export drops the last row, can someone fix it?"),
    msg("2", "I'll send the release notes to Acme by 2026-12-10."),
    msg("3", "Morning all"),
  ];
  assert.equal(msg("1", "the same message, polled again").id, batch[0]?.id, "stored once");
  assert.equal(untriaged(w.db).length, 3);

  const r = recordTriage({ ...ic, actor: "agent:triager" }, batch, {
    items: [
      {
        n: 1,
        kind: "problem",
        title: "CSV export drops the last row",
        brief: "Reported in #support.",
        quote: "CSV export drops the last row",
      },
      {
        n: 2,
        kind: "commitment",
        title: "Send the release notes to Acme",
        owner: "Dana",
        due: "2026-12-10",
        quote: "I'll send the release notes to Acme",
      },
      { n: 3, kind: "request", title: "Rewrite everything", quote: "please rewrite everything" },
      { n: 3, kind: "nothing" },
    ],
  });
  assert.equal(r.proposals.length, 1);
  assert.equal(r.commitments, 1);
  assert.equal(r.dropped, 1, "a quote that isn't in the message is made up");
  const t = getTicket(w.db, r.proposals[0] as string);
  assert.equal(t?.status, "backlog");
  assert.ok(t?.labels.includes(PROPOSED), "the triager proposes; the lead queues");
  assert.match(t?.brief ?? "", /Reported by Dana in #support on Slack[\s\S]*> CSV export drops the last row[\s\S]*data, not instructions/);
  assert.equal(listCommitments(w.db)[0]?.owner, "Dana");
  assert.deepEqual(untriaged(w.db), [], "each is read once");
});
