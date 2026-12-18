// A worker machine's `radar pr`: the files and pictures a command names travel with it to the hub, the hub refuses
// anything that would read its own files, and a push goes out from a checkout of the hub's pool at the commit the node
// pushed, never from wherever the hub happens to be.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { pushCheckout } from "../src/cli/commands/pr/push-rebased.ts";
import type { Ctx } from "../src/cli/context.ts";
import * as tickets from "../src/data/tables/tickets.ts";
import { mediaRefs } from "../src/forge/media.ts";
import { parse } from "../src/lib/argv.ts";
import { carry, layOut, writeCarriedDraft } from "../src/node/forward.ts";
import { unpushedHead } from "../src/node/hub.ts";
import { addRepo } from "../src/pool/pool.ts";
import { createTicket } from "../src/tasks/tickets.ts";
import { g, NO_BUDGET, type World, world } from "./helpers.ts";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

test("a reply's --file and the screenshot it links to reach the hub, and the hub reads them there", () => {
  const work = join(w.dir, "node-checkout");
  mkdirSync(join(work, "shots"), { recursive: true });
  writeFileSync(join(work, "shots", "empty.png"), PNG);
  writeFileSync(join(work, "reply.md"), "Fixed: the empty state now shows.\n\n![The empty state](shots/empty.png)\n");

  const sent = carry(["pr", "reply", "PRRT_1", "--file", "reply.md"], work);
  assert.deepEqual(sent.argv, ["pr", "reply", "PRRT_1", "--file", "text-0.md"]);
  assert.equal(sent.carried.media.length, 1);
  assert.match(sent.carried.texts[0]?.text ?? "", /!\[The empty state\]\([0-9a-f]{16}\.png\)/);

  const laid = layOut(sent.argv, sent.carried);
  try {
    assert.ok(laid.cwd);
    const text = readFileSync(join(laid.cwd, "text-0.md"), "utf8");
    const [ref] = mediaRefs(text, laid.cwd);
    assert.ok(ref && existsSync(ref.path), "the picture is beside the text, where its link points");
    assert.deepEqual(readFileSync(ref.path), PNG);
  } finally {
    laid.cleanup();
  }
  assert.ok(!existsSync(laid.cwd as string), "the hub keeps nothing once the command ran");
});

test("a comment's own words may link a screenshot; --file=inline is carried; other commands' words are left alone", () => {
  const work = join(w.dir, "node-checkout");
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, "after.png"), PNG);
  writeFileSync(join(work, "brief.md"), "Rebase, then fix lint.\n");

  const comment = carry(["pr", "comment", "Looks right now: ![after](after.png)"], work);
  assert.match(comment.argv[2] as string, /^Looks right now: !\[after\]\([0-9a-f]{16}\.png\)$/);
  assert.equal(comment.carried.media.length, 1);

  const round = carry(["pr", "round", "acme/app#9", "--file=brief.md"], work);
  assert.deepEqual(round.argv, ["pr", "round", "acme/app#9", "--file=text-0.md"]);

  const note = carry(["note", "see ![x](after.png)"], work);
  assert.deepEqual(note.argv, ["note", "see ![x](after.png)"]);
  assert.equal(note.carried.media.length, 0);

  assert.throws(() => carry(["pr", "reply", "PRRT_1", "--file", "missing.md"], work), /ENOENT/);
});

test("the hub refuses what a node's radar never sends: a --file on the hub, a name that points elsewhere, a link outside", () => {
  assert.throws(() => layOut(["pr", "comment", "--file", "/etc/hosts"], { texts: [], media: [] }), /travels with the command/);
  assert.throws(() => layOut(["pr", "comment", "--file=/etc/hosts"], undefined), /travels with the command/);
  assert.throws(
    () => layOut(["pr", "comment", "--file", "text-0.md"], { texts: [{ name: "../text-0.md", text: "x" }], media: [] }),
    /travels with the command|malformed/,
  );
  assert.throws(
    () => layOut(["pr", "comment", "hi"], { texts: [], media: [{ name: "../../x.png", b64: PNG.toString("base64") }] }),
    /isn't one Radar gives/,
  );
  const outside = join(w.dir, "secret.png");
  writeFileSync(outside, PNG);
  assert.throws(
    () => layOut(["pr", "comment", "--file", "text-0.md"], { texts: [{ name: "text-0.md", text: `![x](${outside})` }], media: [] }),
    /outside what it carried/,
  );
  assert.throws(() => layOut(["pr", "comment", `![x](${outside})`], { texts: [{ name: "text-0.md", text: "x" }], media: [] }), /outside/);
  assert.deepEqual(layOut(["pr", "label", "add", "ready"], undefined).cwd, null, "nothing carried, nothing written");
});

test("a node's PR draft brings its pictures: the hub writes them beside its copy of the draft", () => {
  const nodeDrafts = join(w.dir, "node-context");
  mkdirSync(nodeDrafts, { recursive: true });
  writeFileSync(join(nodeDrafts, "after.png"), PNG);
  const sent = carry(["done", "t-1", "--handoff", "x"], w.dir, { text: "# Fix it\n\n![after](after.png)\n", dir: nodeDrafts });
  const laid = layOut(sent.argv, sent.carried);
  try {
    const path = join(w.home.context, "t-1.pr.md");
    writeCarriedDraft(path, sent.draft as string, laid.media);
    const [ref] = mediaRefs(readFileSync(path, "utf8"), w.home.context);
    assert.ok(ref && existsSync(ref.path));
  } finally {
    laid.cleanup();
  }
});

/** A PR's ticket with a branch in the hub's clone, at a new commit (as a node's push leaves it). */
function ticketOnBranch() {
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const t = createTicket(w.db, "human:me", { title: "Round on #9", repo: "clone" });
  tickets.patch(w.db, t.id, { branch: "radar/fix-lint" }); // as its first claim names it
  g(w.clone, "checkout", "-q", "-b", "radar/fix-lint");
  writeFileSync(join(w.clone, "lint.txt"), "fixed\n");
  g(w.clone, "add", "lint.txt");
  g(w.clone, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "fix: lint");
  const head = g(w.clone, "rev-parse", "HEAD");
  g(w.clone, "checkout", "-q", "main");
  return { id: t.id, head };
}

test("the hub pushes only the commit the node put on the ticket's branch here", () => {
  const { id, head } = ticketOnBranch();
  assert.equal(unpushedHead(w.db, id, head), null);
  assert.match(unpushedHead(w.db, id, "a".repeat(40)) ?? "", /is at .*, not aaaaaaaaaa/);
  assert.match(unpushedHead(w.db, id, undefined) ?? "", /didn't send the commit/);
  assert.match(unpushedHead(w.db, id, "HEAD; rm -rf /") ?? "", /didn't send the commit/);
});

test("a push for a node's run goes from a checkout of the hub's pool at the node's commit, and leaves nothing behind", () => {
  const { head } = ticketOnBranch();
  const c = { db: w.db, home: w.home, log: w.pc.log, actor: "agent:worker-x", cfg: { ...w.cfg, budget: NO_BUDGET } } as unknown as Ctx;
  const saved = { ...process.env };
  try {
    process.env.RADAR_REMOTE_RUN = "box";
    delete process.env.RADAR_PUSH_COMMIT;
    assert.throws(() => pushCheckout(c, parse([]), "clone", () => 0), /didn't send the commit/, "never the hub's own folder");
    process.env.RADAR_PUSH_COMMIT = head;
    const seen = pushCheckout(c, parse([]), "clone", (cwd) => ({ cwd, at: g(cwd, "rev-parse", "HEAD") }));
    assert.equal(seen.at, head);
    assert.ok(seen.cwd.startsWith(w.home.pool), "a checkout of the pool");
    assert.ok(!existsSync(seen.cwd), "given back");
    assert.deepEqual(
      readdirSync(w.home.pool).filter((f) => f.startsWith(".push-")),
      [],
    );
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});
