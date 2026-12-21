// Screenshots and recordings in what Radar sends a forge (src/forge/media.ts): local files linked from markdown are
// checked by their bytes, hosted on the PR's repo, and linked from there; nothing else leaves the machine.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { GiteaForge } from "../src/forge/gitea/gitea.ts";
import { GhCli } from "../src/forge/github/github.ts";
import { attachMedia, MEDIA_BRANCH, MEDIA_MAX_BYTES, mediaProblem, mediaRefs, sniff, stageMedia } from "../src/forge/media.ts";
import { answerAsk, listAsks } from "../src/inbox/asks.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { addRepo } from "../src/pool/pool.ts";
import { createPr, getPr, submitReview, syncPrs } from "../src/prs/prs.ts";
import { createTicket, getTicket } from "../src/tasks/tickets.ts";
import { FakeGitHub, snap } from "./fakes.ts";
import { g, type World, world } from "./helpers.ts";

/** A 1×1 PNG. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
/** The start of an MP4 (an ftyp box), which is all sniffing reads. */
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(16)]);

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "radar-media-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const file = (name: string, bytes: Buffer | string) => {
  const p = join(dir, name);
  writeFileSync(p, bytes);
  return p;
};

test("a file is media by its bytes, not its name", () => {
  assert.deepEqual(sniff(PNG), { ext: "png", kind: "image" });
  assert.deepEqual(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), { ext: "jpg", kind: "image" });
  assert.deepEqual(sniff(Buffer.from("GIF89a...")), { ext: "gif", kind: "image" });
  assert.deepEqual(sniff(Buffer.from("RIFF\0\0\0\0WEBPVP8 ")), { ext: "webp", kind: "image" });
  assert.deepEqual(sniff(MP4), { ext: "mp4", kind: "video" });
  assert.deepEqual(sniff(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0])), { ext: "webm", kind: "video" });
  assert.equal(sniff(Buffer.from("-----BEGIN OPENSSH PRIVATE KEY-----")), null);
  assert.equal(sniff(Buffer.from("<svg onload=alert(1)>")), null, "SVG can carry script: not uploaded");
});

test("only links to local media files count: URLs, anchors, other files and code examples are left alone", () => {
  const text = [
    "![After](shots/after.png) and [the recording](<my clips/demo.webm>)",
    "![Remote](https://example.com/a.png) [anchor](#why) [doc](docs/README.md) ![file](file:///tmp/x.gif)",
    "`![inline](code.png)`",
    "```md",
    "![fenced](example.png)",
    "```",
  ].join("\n");
  const refs = mediaRefs(text, "/work");
  assert.deepEqual(
    refs.map((r) => [r.image, r.label, r.path]),
    [
      [true, "After", "/work/shots/after.png"],
      [false, "the recording", "/work/my clips/demo.webm"],
      [true, "file", "/tmp/x.gif"],
    ],
  );
});

test("attaching uploads each file once, links a picture as an image and a video as a link, and leaves the rest of the text as written", () => {
  const gh = new FakeGitHub();
  const png = file("after.png", PNG);
  const mp4 = file("clip.mp4", MP4);
  const out = attachMedia(
    gh,
    { owner: "acme", name: "app" },
    `## Screens\n\n![After](${png})\n\nSame again: ![](after.png)\n\n![The menu closing](${mp4})\n\n![Elsewhere](https://x.test/a.png)`,
    dir,
  );
  assert.equal(gh.attached.size, 2, "the same picture twice is one upload");
  const [pngName, mp4Name] = [...gh.attached.keys()];
  assert.match(pngName ?? "", /^[0-9a-f]{16}\.png$/, "named by content, never by the local path (which may hold a ticket id)");
  assert.match(mp4Name ?? "", /^[0-9a-f]{16}\.mp4$/);
  assert.equal(
    out,
    [
      "## Screens",
      "",
      `![After](https://github.com/acme/app/blob/c0ffee/${pngName}?raw=true)`,
      "",
      `Same again: ![](https://github.com/acme/app/blob/c0ffee/${pngName}?raw=true)`,
      "",
      `[▶ The menu closing](https://github.com/acme/app/blob/c0ffee/${mp4Name}?raw=true)`,
      "",
      "![Elsewhere](https://x.test/a.png)",
    ].join("\n"),
  );
  const plain = "No pictures here.";
  assert.equal(attachMedia(gh, { owner: "acme", name: "app" }, plain, dir), plain);
});

test("nothing goes out unless every linked file is real media under the cap, and the refusal names each one", () => {
  const gh = new FakeGitHub();
  const good = file("good.png", PNG);
  const key = file("id_ed25519.png", "-----BEGIN OPENSSH PRIVATE KEY-----\n");
  const text = `![ok](${good}) ![key](${key}) ![gone](${join(dir, "missing.png")})`;
  assert.throws(
    () => attachMedia(gh, { owner: "acme", name: "app" }, text, dir),
    (e: Error) => {
      assert.match(e.message, /id_ed25519\.png isn't an image/);
      assert.match(e.message, /missing\.png: no such file/);
      return true;
    },
  );
  assert.equal(gh.attached.size, 0, "not even the good one");
  const big = file("big.png", Buffer.concat([PNG, Buffer.alloc(MEDIA_MAX_BYTES)]));
  assert.match(mediaProblem(`![big](${big})`, dir) ?? "", /over the 25 MiB/);
  assert.equal(mediaProblem(`![ok](${good})`, dir), null);
});

test("staging copies each file by its hash and points the link at the copy", () => {
  const png = file("shot.png", PNG);
  const keep = join(dir, "kept");
  const out = stageMedia("![The bug](shot.png)", dir, keep);
  const m = /^!\[The bug\]\((.+)\)$/.exec(out);
  assert.ok(m);
  assert.match(m[1] as string, /kept\/[0-9a-f]{16}\.png$/);
  rmSync(png);
  assert.ok(existsSync(m[1] as string), "the copy outlives the original");
});

/** GhCli with GitHub's REST API played by a script of answers. */
class ScriptedGh extends GhCli {
  calls: { method: string; path: string; body?: unknown }[] = [];
  head: string | null = null;
  races = 0;
  protected override rest(method: string, path: string, body?: unknown, o: { ok404?: boolean } = {}) {
    this.calls.push({ method, path, body });
    if (path.endsWith("/git/blobs")) return { sha: "blob1" };
    if (path.endsWith("/git/trees")) return { sha: "tree1" };
    if (path.endsWith("/git/commits")) return { sha: `commit${this.calls.length}` };
    if (method === "GET" && path.includes("/git/ref/heads/")) {
      if (!this.head && o.ok404) return null;
      return { object: { sha: this.head } };
    }
    if (method === "PATCH" && this.races-- > 0) {
      this.head = "theirs";
      throw new Error("GitHub PATCH: Update is not a fast forward (HTTP 422)");
    }
    this.head = (body as { sha: string }).sha;
    return {};
  }
}

test("GitHub: the first upload starts the media branch; later ones go on top of it, again on the new head after a race", () => {
  const gh = new ScriptedGh();
  const url = gh.attach({ owner: "acme", name: "app" }, { name: "abc.png", bytes: PNG });
  const create = gh.calls.find((c) => c.method === "POST" && c.path === "repos/acme/app/git/refs");
  assert.deepEqual(create?.body, { ref: `refs/heads/${MEDIA_BRANCH}`, sha: gh.head });
  const first = gh.calls.find((c) => c.path.endsWith("/git/commits"))?.body as { parents: string[]; message: string };
  assert.deepEqual(first.parents, [], "an orphan branch: none of the repo's code");
  assert.match(first.message, /\[skip ci\]/);
  assert.equal(url, `https://github.com/acme/app/blob/${gh.head}/abc.png?raw=true`);

  gh.calls = [];
  gh.races = 1;
  const before = gh.head;
  gh.attach({ owner: "acme", name: "app" }, { name: "def.png", bytes: PNG });
  const commits = gh.calls.filter((c) => c.path.endsWith("/git/commits")).map((c) => (c.body as { parents: string[] }).parents);
  assert.deepEqual(commits, [[before], ["theirs"]], "retried on top of the upload that won");
  assert.equal(gh.calls.filter((c) => c.path.endsWith("/git/blobs")).length, 1, "the file is sent once");
});

class ScriptedGitea extends GiteaForge {
  calls: { method: string; path: string; body?: unknown }[] = [];
  branch = false;
  files = new Set<string>();
  override api(method: string, path: string, body?: unknown) {
    this.calls.push({ method, path, body });
    if (method === "GET" && path.includes("/contents/"))
      return this.files.has(path.split("/contents/")[1]?.split("?")[0] ?? "") ? {} : null;
    if (method === "GET" && path.includes("/branches/")) return this.branch ? {} : null;
    if (method === "POST") {
      this.branch = true;
      this.files.add(path.split("/contents/")[1] ?? "");
    }
    return {};
  }
}

test("Forgejo: the first upload cuts the media branch, the next goes on it, and a file already there isn't sent again", () => {
  const f = new ScriptedGitea({ host: "git.home.lan", token: "t", kind: "forgejo" });
  const url = f.attach({ owner: "acme", name: "app" }, { name: "abc.png", bytes: PNG });
  assert.equal(url, `https://git.home.lan/acme/app/raw/branch/${MEDIA_BRANCH}/abc.png`);
  assert.equal((f.calls.at(-1)?.body as { new_branch?: string } | undefined)?.new_branch, MEDIA_BRANCH);
  f.attach({ owner: "acme", name: "app" }, { name: "def.png", bytes: PNG });
  assert.equal((f.calls.at(-1)?.body as { branch?: string } | undefined)?.branch, MEDIA_BRANCH);
  const n = f.calls.length;
  f.attach({ owner: "acme", name: "app" }, { name: "abc.png", bytes: PNG });
  assert.equal(f.calls.length, n + 1, "one look, no upload");
});

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

const setup = () => {
  const repo = addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const gh = new FakeGitHub();
  const c = {
    db: w.db,
    home: w.home,
    cfg: { ...w.cfg, prPowers: "push-reply" as const },
    log: consoleLogger("t", "off"),
    gh,
    slugOf: () => "acme/app",
  };
  return { repo, gh, c };
};

test("a PR opens with its draft's screenshots uploaded and linked; a draft linking something that isn't one opens nothing and pushes nothing", () => {
  const { repo, gh, c } = setup();
  const t = createTicket(w.db, "t", { title: "Empty state for the inbox", repo: repo.name });
  w.db.prepare("UPDATE tickets SET branch = 'radar/empty-state', status = 'in_progress', claimed_by = 'w1' WHERE id = ?").run(t.id);
  const ticket = getTicket(w.db, t.id) as NonNullable<ReturnType<typeof getTicket>>;
  g(w.clone, "checkout", "-q", "-b", "radar/empty-state");
  writeFileSync(join(w.clone, "empty.txt"), "empty\n");
  g(w.clone, "add", ".");
  g(w.clone, "commit", "-qm", "feat: empty state");
  const media = join(dir, "media");
  mkdirSync(media);
  writeFileSync(join(media, "after.png"), PNG);
  writeFileSync(join(media, "notes.png"), "just text");
  const open = (body: string) =>
    createPr(c, "agent:worker-x", { ticket, repo, cwd: w.clone, title: "feat: empty state", body, draft: false, mediaBase: media });

  assert.throws(() => open("## Screens\n\n![After](notes.png)"), /notes\.png isn't an image/);
  assert.equal(g(w.upstream, "branch", "--list", "radar/empty-state"), "", "refused before the push");
  assert.equal(gh.created.length + gh.attached.size, 0);

  open("## Screens\n\n![After](after.png)");
  const body = (gh.created[0] as { body: string }).body;
  assert.match(body, /!\[After\]\(https:\/\/github\.com\/acme\/app\/blob\/c0ffee\/[0-9a-f]{16}\.png\?raw=true\)/);
});

test("a drafted review keeps its own copies of its screenshots, and they're uploaded when the person posts it", () => {
  const { gh, c } = setup();
  gh.asked = [snap(9, { author: "sam", headRef: "sam/thing" })];
  syncPrs(c);
  const shot = file("overflow.png", PNG);
  submitReview(
    c,
    "agent:worker-x",
    getPr(w.db, "acme/app#9") as never,
    {
      event: "REQUEST_CHANGES",
      body: "The table overflows on a phone:\n\n![The table at 390px](overflow.png)",
      comments: [{ path: "a.css", line: 3, body: `This width: ![](${shot})` }],
    },
    dir,
  );
  assert.equal(gh.attached.size, 0, "nothing leaves before the person says so");
  rmSync(shot);
  const ask = listAsks(w.db, { status: "open" }).find((a) => a.context.some((r) => r.startsWith("review-draft:acme/app#9|")));
  assert.ok(ask);
  answerAsk(w.db, "human:t", ask.id, { choice: 0 }, { gh });
  assert.equal(gh.attached.size, 1, "one picture, linked twice");
  const posted = gh.posted[0] as { body: string; comments: { body: string }[] };
  assert.match(posted.body, /!\[The table at 390px\]\(https:\/\/github\.com\/acme\/app\/blob\/c0ffee\//);
  assert.match(posted.comments[0]?.body ?? "", /^This width: !\[\]\(https:\/\/github\.com\//);
});
