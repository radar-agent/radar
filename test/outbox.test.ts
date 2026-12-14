// The outbox (src/services/outbox.ts): a send whose grant is ask waits for the person; they send it, edit it, send it
// back with a note or drop it, and Radar hears what came of it. Anything that appears as the person always asks.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { inboxItems } from "../src/inbox/inbox.ts";
import { leadEvents } from "../src/lead/wake.ts";
import { listEdits } from "../src/learn/edits.ts";
import { DEFAULT_CONFIG } from "../src/lib/config.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { setSecret } from "../src/secrets/vault.ts";
import { runAction } from "../src/services/actions.ts";
import { servicesBrief } from "../src/services/brief.ts";
import { approve, drop, getOutbox, revise, sendApproved, sendBack, waitingOutbox, withdraw } from "../src/services/outbox.ts";
import { grantOf, type Outgoing, type Service, ServiceError, setGrant } from "../src/services/service.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

/** A service that sends: a note (team), a channel post (others), a customer reply (as the person). Records what went. */
function acme(fail = false) {
  const sent: Outgoing[] = [];
  const send = (audience: "team" | "others" | "as-person") => ({
    audience,
    compose: async (_c: unknown, a: { pos: string[] }) => ({
      target: `${audience} ${a.pos[0]}`,
      text: a.pos.slice(1).join(" "),
      payload: { to: a.pos[0] },
      context: "Dana: the export drops the last row",
      link: "https://acme.test/c/1",
    }),
    deliver: async (_c: unknown, o: Outgoing) => {
      if (fail) throw new ServiceError("Acme said: 503");
      sent.push(o);
      return `https://acme.test/m/${sent.length}`;
    },
  });
  const s: Service = {
    id: "acme",
    name: "Acme",
    doc: "Acme.",
    brief: "Acme's inbox.",
    secrets: ["ACME_TOKEN"],
    connect: "radar secret set ACME_TOKEN",
    check: async () => ({ ok: true }),
    sources: [],
    actions: [
      { verb: "note", access: "write", help: "radar acme note <id> <text>", send: send("team") },
      { verb: "post", access: "write", help: "radar acme post <id> <text>", send: send("others") },
      { verb: "reply", access: "write", help: "radar acme reply <id> <text>", send: send("as-person") },
    ],
  };
  return { s, sent };
}

const ctx = (role: string | null) => ({
  db: w.db,
  home: w.home,
  cfg: DEFAULT_CONFIG,
  log: consoleLogger("t", "off"),
  actor: role ? `human:me via ${role}` : "human:me",
  role,
});
const args = (...pos: string[]) => ({ pos, flags: new Map<string, string[]>() });
const person = () => ({ db: w.db, home: w.home, actor: "human:me", cfg: DEFAULT_CONFIG, log: consoleLogger("t", "off") });
const news = () => leadEvents(w.db, 0).items.map((i) => i.text);

test("what only the team reads goes at once; what others read waits; a reply as the person always waits, whatever the grant", async () => {
  const { s, sent } = acme();
  setSecret(w, "human:me", "ACME_TOKEN", "acme-test-token-0000");
  assert.match(await runAction(ctx("lead"), s, "note", args("7", "Looked into it")), /^Sent team 7: https:\/\/acme\.test\/m\/1/);
  assert.equal(sent.length, 1);
  assert.match(await runAction(ctx("lead"), s, "post", args("7", "Fixed now")), /Held for the person's OK: ob-/);
  assert.match(await runAction(ctx("lead"), s, "reply", args("7", "Thanks Dana, fixed")), /Held for the person's OK/);
  assert.equal(sent.length, 1, "nothing else went");
  assert.equal(waitingOutbox(w.db).length, 2);

  // The person's own command is theirs: it goes.
  assert.match(await runAction(ctx(null), s, "reply", args("7", "On it")), /^Sent/);

  assert.throws(() => setGrant(w.db, "human:me", s, "reply", "auto"), /appears as you/);
  assert.throws(() => setGrant(w.db, "human:me via lead", s, "post", "auto"), /the person's to set/, "not even the lead");
  setGrant(w.db, "human:me", s, "post", "auto");
  assert.equal(grantOf(w.db, s, "post"), "auto");
  assert.match(await runAction(ctx("lead"), s, "post", args("8", "Done")), /^Sent/);
  setGrant(w.db, "human:me", s, "note", "never");
  await assert.rejects(runAction(ctx("lead"), s, "note", args("8", "x")), /doesn't let Radar acme note/);
  const brief = servicesBrief(w.db, [s]).join("\n");
  assert.match(brief, /`radar acme reply <id> <text>` \(waits for the person's OK/);
  assert.match(brief, /`radar acme post <id> <text>` \(goes at once\)/);
  assert.doesNotMatch(brief, /acme note/, "what the person doesn't allow isn't offered");
});

test("the person sends it, edits it (kept to learn from), sends it back with a note, or drops it; Radar hears each", async () => {
  const { s, sent } = acme();
  setSecret(w, "human:me", "ACME_TOKEN", "acme-test-token-0000");
  for (const t of ["Thanks Dana, fixed", "Second", "Third"]) await runAction(ctx("lead"), s, "reply", args("7", t));
  const [a, b, c] = waitingOutbox(w.db);
  assert.ok(a && b && c);

  const items = inboxItems(person() as never).filter((i) => i.kind === "outbox");
  assert.equal(items.length, 3);
  assert.match(items[0]?.title ?? "", /^Send as-person 7\?/);
  assert.match(items[0]?.detail ?? "", /Dana: the export drops the last row[\s\S]*Thanks Dana, fixed/);
  assert.equal(items[0]?.edit?.text, "Thanks Dana, fixed");

  const started: string[] = [];
  const start = (_c: unknown, id: string) => started.push(id);
  approve(person(), a.id, "Thanks Dana: fixed in today's release.", start);
  assert.deepEqual(started, [a.id], "sending starts in its own process");
  assert.equal(getOutbox(w.db, a.id)?.status, "approved");
  assert.equal(listEdits(w.db)[0]?.after, "Thanks Dana: fixed in today's release.", "the edit is kept to learn from");
  await sendApproved(ctx(null), a.id, [s]);
  assert.equal(sent[0]?.text, "Thanks Dana: fixed in today's release.", "exactly what the person left");
  assert.equal(getOutbox(w.db, a.id)?.status, "sent");

  sendBack(person(), b.id, "too stiff, say sorry first");
  drop(person(), c.id);
  await assert.rejects(sendApproved(ctx(null), b.id, [s]), /only what the person approved is sent/);
  assert.throws(() => approve(person(), c.id, undefined, start), /dropped, not waiting/);

  const heard = news().join("\n");
  assert.match(heard, /acme: sent ob-[^ ]+ \(as-person 7\), as the person edited it: https:\/\/acme\.test\/m\/1/);
  assert.match(heard, /acme: the person sent back ob-.* with a note: “too stiff, say sorry first”/);
  assert.match(heard, /acme: the person dropped ob-/);
});

test("until the person decides, Radar revises a held message in place or withdraws it; never someone else's, never one decided", async () => {
  const { s, sent } = acme();
  setSecret(w, "human:me", "ACME_TOKEN", "acme-test-token-0000");
  await runAction(ctx("lead"), s, "reply", args("7", "Thanks Dana, we're looking into it"));
  await runAction(ctx("lead"), s, "reply", args("8", "Thanks Lee, fixed"));
  const [a, b] = waitingOutbox(w.db);
  assert.ok(a && b);
  const lead = { db: w.db, home: w.home, actor: "human:me via lead" };

  // Things changed: the same item now says the new text, and the person's edits are measured against it.
  assert.match(revise(lead, a.id, "Thanks Dana, it's fixed in today's release", "the fix shipped"), /now says the new text/);
  assert.equal(waitingOutbox(w.db).length, 2, "no second message beside it");
  const items = inboxItems(person() as never).filter((i) => i.kind === "outbox");
  assert.equal(items.find((i) => i.edit?.text?.includes("today's release"))?.edit?.text, "Thanks Dana, it's fixed in today's release");
  approve(person(), a.id, undefined, () => {});
  await sendApproved(ctx(null), a.id, [s]);
  assert.equal(sent[0]?.text, "Thanks Dana, it's fixed in today's release");
  assert.equal(listEdits(w.db).length, 0, "sent as Radar last wrote it: not an edit by the person");
  assert.throws(() => revise(lead, a.id, "too late"), /is sent/, "a decided message can't change");

  // One the person sent back is rewritten in place and waits again.
  sendBack(person(), b.id, "say sorry first");
  assert.match(news().join("\n"), new RegExp(`radar outbox revise ${b.id}`));
  assert.throws(() => revise({ ...lead, actor: "agent:worker-rd-other" }, b.id, "x"), /only it, the lead or the person/);
  revise(lead, b.id, "Sorry for the wait, Lee: it's fixed");
  assert.equal(getOutbox(w.db, b.id)?.status, "waiting");

  // Or taken back: it leaves the inbox and is never sent.
  assert.match(withdraw(lead, b.id, "Lee already heard on the call"), /withdrawn: it won't be sent/);
  assert.equal(getOutbox(w.db, b.id)?.status, "dropped");
  assert.equal(inboxItems(person() as never).filter((i) => i.kind === "outbox").length, 0);
  await assert.rejects(sendApproved(ctx(null), b.id, [s]), /only what the person approved is sent/);
});

test("a send that fails comes back to the person to try again or drop, and Radar hears why", async () => {
  const { s } = acme(true);
  setSecret(w, "human:me", "ACME_TOKEN", "acme-test-token-0000");
  await runAction(ctx("lead"), s, "post", args("7", "Fixed"));
  const [r] = waitingOutbox(w.db);
  assert.ok(r);
  approve(person(), r.id, undefined, () => {});
  await sendApproved(ctx(null), r.id, [s]);
  assert.equal(getOutbox(w.db, r.id)?.status, "failed");
  const item = inboxItems(person() as never).find((i) => i.kind === "outbox");
  assert.match(item?.title ?? "", /^Couldn't send others 7/);
  assert.deepEqual(
    item?.actions.map((x) => x.label),
    ["try again", "drop"],
  );
  assert.match(news().join("\n"), /acme: couldn't send ob-.*: Acme said: 503/);
});
