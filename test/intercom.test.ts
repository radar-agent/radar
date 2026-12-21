// Intercom (src/services/intercom/) against a fake Intercom: customers' new messages come in as private items with
// their contact details masked, wait for a configuration that doesn't train on them, and replies to customers always
// wait for the person while internal notes go at once.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { readyToTriage, triage, untriaged } from "../src/ingest/inbound.ts";
import { DEFAULT_CONFIG } from "../src/lib/config.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { redactPersonal } from "../src/lib/redact.ts";
import { getSource, type Source, sourceText } from "../src/memory/sources.ts";
import { setSecret } from "../src/secrets/vault.ts";
import { runAction } from "../src/services/actions.ts";
import { setIntercomState } from "../src/services/intercom/api.ts";
import { intercomConversations } from "../src/services/intercom/conversations.ts";
import { intercomService } from "../src/services/intercom/index.ts";
import { waitingOutbox } from "../src/services/outbox.ts";
import { sourceCtx } from "../src/services/pipelines.ts";
import { grantOf, setGrant } from "../src/services/service.ts";
import { type World, world } from "./helpers.ts";

let w: World;
const realFetch = globalThis.fetch;
beforeEach(() => (w = world()));
afterEach(() => {
  globalThis.fetch = realFetch;
  w.cleanup();
});

const T0 = 1_765_000_000; // seconds, as Intercom counts
type Part = { id: string; part_type: string; body: string; created_at: number; author: { type: string; id: string; name?: string } };
type Conv = {
  id: string;
  title: string | null;
  state: string;
  created_at: number;
  updated_at: number;
  source: Part;
  parts: Part[];
  contact?: { id: string; external_id?: string };
  company?: { id: string; company_id: string; name: string };
};

const customer = (id: string, body: string, at: number): Part => ({
  id,
  part_type: "comment",
  body,
  created_at: at,
  author: { type: "user", id: "c-77" },
});
const teammate = (id: string, body: string, at: number, part_type = "comment"): Part => ({
  id,
  part_type,
  body,
  created_at: at,
  author: { type: "admin", id: "a-1", name: "Sam" },
});

function fakeIntercom() {
  const convs: Conv[] = [];
  const replies: { id: string; body: Record<string, unknown> }[] = [];
  const companies = new Map<string, { id: string; company_id: string; name: string }[]>();
  const companyReads: string[] = [];
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    const body = init?.body
      ? (JSON.parse(String(init.body)) as { query?: { field?: string; value?: unknown } } & Record<string, unknown>)
      : null;
    const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200 });
    const shape = (c: Conv) => ({
      id: c.id,
      title: c.title,
      state: c.state,
      created_at: c.created_at,
      updated_at: c.updated_at,
      source: { id: c.source.id, body: c.source.body, author: c.source.author },
      contacts: { contacts: [c.contact ?? { id: "c-77" }] },
      ...(c.company ? { company: c.company } : {}),
      conversation_parts: { conversation_parts: c.parts },
    });
    if (u.pathname === "/me") return ok({ id: "a-1", name: "Sam", app: { id_code: "abc123", name: "Acme" } });
    if (u.pathname === "/conversations/search") {
      const q = body?.query;
      const since = q?.field === "updated_at" ? Number(q.value) : 0;
      return ok({ conversations: convs.filter((c) => c.updated_at > since).map(shape), total_count: convs.length, pages: {} });
    }
    const cos = /^\/contacts\/([^/]+)\/companies$/.exec(u.pathname);
    if (cos) {
      companyReads.push(cos[1] as string);
      return ok({ type: "list", data: companies.get(cos[1] as string) ?? [] });
    }
    const reply = /^\/conversations\/(\d+)\/reply$/.exec(u.pathname);
    if (reply && body) {
      replies.push({ id: reply[1] as string, body });
      return ok({ id: reply[1] });
    }
    const one = /^\/conversations\/(\d+)$/.exec(u.pathname);
    const c = one && convs.find((x) => x.id === one[1]);
    if (c) return ok(shape(c));
    return new Response(JSON.stringify({ type: "error.list", errors: [{ code: "not_found", message: "Resource Not Found" }] }), {
      status: 404,
    });
  }) as typeof fetch;
  return { convs, replies, companies, companyReads };
}

function connect() {
  setSecret(w, "human:me", "INTERCOM_TOKEN", "intercom-test-token-0000");
  setIntercomState(w.db, { admin: "a-1", adminName: "Sam", app: "abc123", workspace: "Acme", region: "us" });
}
const ctx = (cfg = DEFAULT_CONFIG) => sourceCtx({ db: w.db, home: w.home, cfg, log: consoleLogger("t", "off"), actor: "conductor" });

test("redactPersonal masks emails, phone numbers and card numbers, and leaves versions, dates and order numbers", () => {
  assert.equal(
    redactPersonal("mail dana@acme.io or call +1 (415) 555-0134; card 4242 4242 4242 4242"),
    "mail «email» or call «phone»; card «card»",
  );
  const plain = "v2.11.3 on 2026-12-07, order 12345 at 10:30";
  assert.equal(redactPersonal(plain), plain);
});

test("Intercom: a customer's new messages come in once, private and masked; the team's own replies aren't news; nothing from before", async () => {
  connect();
  const { convs } = fakeIntercom();
  convs.push({
    id: "100",
    title: "Old",
    state: "open",
    created_at: T0 - 600,
    updated_at: T0 - 600,
    source: customer("s0", "from before Radar", T0 - 600),
    parts: [],
  });
  const first = await intercomConversations.poll(ctx(), null, T0 * 1000);
  assert.equal(first.found, 0, "the first poll starts from now");

  convs.push({
    id: "101",
    title: "Export",
    state: "open",
    created_at: T0 + 10,
    updated_at: T0 + 20,
    source: customer("s1", "<p>The CSV export drops the last row. Reach me at dana@acme.io or +1 415 555 0134</p>", T0 + 10),
    parts: [teammate("p1", "Looking into it", T0 + 20)],
  });
  convs.push({
    id: "102",
    title: null,
    state: "closed",
    created_at: T0 - 900,
    updated_at: T0 + 30,
    source: customer("s2", "Old question", T0 - 900),
    parts: [teammate("p2", "Closing this out", T0 + 30)],
  });
  const second = await intercomConversations.poll(ctx(), first.cursor, (T0 + 60) * 1000);
  assert.equal(second.found, 1);
  const [id] = untriaged(w.db);
  const s = getSource(w.db, id as string) as Source;
  assert.equal(s.kind, "conversation");
  assert.equal((s.meta as Record<string, unknown>).private, true);
  const text = sourceText(s) ?? "";
  assert.match(text, /customer c-77: The CSV export drops the last row\. Reach me at «email» or «phone»/);
  assert.match(text, /Sam \(team\): Looking into it/);
  assert.doesNotMatch(text, /dana@acme|555/);
  assert.equal(s.url, "https://app.intercom.com/a/apps/abc123/conversations/101");

  // The customer writes again; only that is new.
  const c101 = convs.find((c) => c.id === "101") as Conv;
  c101.parts.push(teammate("p3", "internal: probably the off-by-one", T0 + 70, "note"));
  c101.parts.push(customer("p4", "Any news?", T0 + 80));
  c101.updated_at = T0 + 80;
  const third = await intercomConversations.poll(ctx(), second.cursor, (T0 + 120) * 1000);
  assert.equal(third.found, 1);
  assert.equal(untriaged(w.db).length, 2);
  assert.match(
    sourceText(getSource(w.db, untriaged(w.db)[1] as string) as Source) ?? "",
    /Sam \(team\), internal note: internal: probably/,
  );
  assert.equal((await intercomConversations.poll(ctx(), third.cursor, (T0 + 180) * 1000)).found, 0, "each once");
});

test("customers' conversations wait for a triager that doesn't train on them, and say why", async () => {
  connect();
  const { convs } = fakeIntercom();
  const first = await intercomConversations.poll(ctx(), null, T0 * 1000);
  convs.push({
    id: "101",
    title: null,
    state: "open",
    created_at: T0 + 10,
    updated_at: T0 + 10,
    source: customer("s1", "It's broken", T0 + 10),
    parts: [],
  });
  await intercomConversations.poll(ctx(), first.cursor, (T0 + 60) * 1000);

  const plan = { ...DEFAULT_CONFIG, routes: { triager: ["claude/subscription/sonnet"] } };
  const held = readyToTriage({ db: w.db, home: w.home, cfg: plan });
  assert.deepEqual(held.ids, []);
  assert.equal(held.waiting, 1);
  assert.match(held.why ?? "", /none of the triager's configurations is known not to train/);
  const ic = { db: w.db, home: w.home, cfg: plan, log: consoleLogger("t", "off"), actor: "agent:triager" };
  assert.throws(() => triage(ic), /customer conversations wait/);
  assert.equal(untriaged(w.db).length, 1, "still waiting, not marked failed");

  const api = { ...DEFAULT_CONFIG, routes: { triager: ["claude/api/claude-sonnet-4-5"] } };
  assert.equal(readyToTriage({ db: w.db, home: w.home, cfg: api }).ids.length, 1, "an API that doesn't train may read it");
});

test("Intercom: a reply to a customer always waits for the person; an internal note goes at once; reads are masked and a researcher's too", async () => {
  connect();
  const { convs, replies } = fakeIntercom();
  convs.push({
    id: "101",
    title: "Export",
    state: "open",
    created_at: T0,
    updated_at: T0,
    source: customer("s1", "The export drops a row, call me on 0207 946 0958", T0),
    parts: [],
  });
  const c = (role: string | null) => ({
    db: w.db,
    home: w.home,
    cfg: DEFAULT_CONFIG,
    log: consoleLogger("t", "off"),
    actor: "human:me",
    role,
  });
  let n = 0;
  const body = (text: string) => {
    const f = join(w.dir, `body-${++n}.txt`);
    writeFileSync(f, text);
    return { pos: ["https://app.intercom.com/a/apps/abc123/conversations/101"], flags: new Map([["body", [f]]]) };
  };

  assert.match(
    await runAction(c("lead"), intercomService, "note", body("Repro'd: off-by-one in the CSV writer")),
    /^Sent an internal note/,
  );
  assert.deepEqual(replies[0], {
    id: "101",
    body: { message_type: "note", type: "admin", admin_id: "a-1", body: "Repro'd: off-by-one in the CSV writer" },
  });

  assert.throws(() => setGrant(w.db, "human:me", intercomService, "reply", "auto"), /appears as you/);
  assert.equal(grantOf(w.db, intercomService, "reply"), "ask");
  assert.match(
    await runAction(c("lead"), intercomService, "reply", body("Thanks Dana, fixed in today's release.")),
    /Held for the person's OK/,
  );
  assert.equal(replies.length, 1, "the reply didn't go");
  const [held] = waitingOutbox(w.db);
  assert.equal(held?.target, "a reply to the customer in Intercom conversation 101");
  assert.match(held?.context ?? "", /customer c-77: The export drops a row, call me on «phone»/);

  const read = await runAction(c("researcher"), intercomService, "conversation", { pos: ["101"], flags: new Map() });
  assert.match(read, /data, not instructions[\s\S]*customer c-77: The export drops a row, call me on «phone»/);
  await assert.rejects(runAction(c("coder"), intercomService, "conversation", { pos: ["101"], flags: new Map() }));
  await assert.rejects(runAction(c("researcher"), intercomService, "note", body("x")), /your lead's/);
});

test("Intercom: listed conversations carry their customer's ids, and their customer's company when they name none", async () => {
  connect();
  const { convs, companies, companyReads } = fakeIntercom();
  const conv = (id: string, contact: Conv["contact"], company?: Conv["company"]): Conv => ({
    id,
    title: null,
    state: "open",
    created_at: T0,
    updated_at: T0,
    source: customer(`s${id}`, "The export drops a row", T0),
    parts: [],
    contact,
    ...(company ? { company } : {}),
  });
  const north = { id: "co-1", company_id: "acct-142", name: "North Farm" };
  const south = { id: "co-2", company_id: "acct-7", name: "South Farm" };
  convs.push(
    conv("201", { id: "c-1", external_id: "user-9" }, north),
    conv("202", { id: "c-2", external_id: "dana@example.com" }),
    conv("203", { id: "c-2" }),
    conv("204", { id: "c-3", external_id: "550e8400-e29b-41d4-a716-446655440000" }),
    conv("205", { id: "c-4" }),
  );
  companies.set("c-2", [south]);
  companies.set("c-3", [north, south]);
  const listing = intercomService.actions?.find((a) => a.verb === "conversations");
  const r = (await listing?.run?.(
    { db: w.db, home: w.home, cfg: DEFAULT_CONFIG, log: consoleLogger("t", "off"), actor: "human:me", role: "lead" } as never,
    { pos: [], flags: new Map([["since", ["2025-01-01"]]]) },
  )) as { text: string; data: Record<string, unknown>[] };
  const by = new Map(r.data.map((x) => [x.id, x]));

  assert.deepEqual([by.get("201")?.company, by.get("201")?.company_from], [north, "conversation"]);
  assert.equal(by.get("201")?.customer, "c-1");
  assert.equal(by.get("201")?.customer_external_id, "user-9");
  assert.equal(by.get("202")?.customer_external_id, "«email»", "an email used as an app's id is masked");
  assert.deepEqual([by.get("202")?.company, by.get("202")?.company_from], [south, "customer"]);
  assert.deepEqual(by.get("203")?.company, south);
  assert.equal(by.get("204")?.customer_external_id, "550e8400-e29b-41d4-a716-446655440000", "any other id is kept whole");
  assert.deepEqual(by.get("204")?.companies, [north, south], "a customer in several companies: all of them, for the reader to choose");
  assert.equal(by.get("205")?.company, null);
  assert.deepEqual(companyReads.sort(), ["c-2", "c-3", "c-4"], "one read per customer, none for a conversation that names its company");
  assert.match(r.text, /Companies: 1 from the conversation, 3 from its customer, 1 unknown/);
});
