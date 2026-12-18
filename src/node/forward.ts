// What a worker on another machine sends with a command it runs on the hub (the `cli` run call, src/node/hub.ts), and
// how the hub lays it out before running it. The files a command names (`--file f`), the screenshots and recordings its
// text links to, and the PR draft are on the node; the command runs on the hub, so they travel as content and are
// written to a folder of the call's own there. A push (`radar pr push-rebased`, `push-fast-forward`, `create`) names
// the commit to push, which the node has already pushed to the hub's copy of the ticket's branch: the hub pushes it to
// the forge from a checkout of its own pool (src/cli/commands/pr/push-rebased.ts, `pushCheckout`).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { isPackedName, mediaRefs, packMedia } from "../forge/media.ts";

/** The `radar pr` verbs that push the ticket's branch to the forge: on a node, the commit to push goes along. */
export const PR_PUSHES = new Set(["push", "push-rebased", "push-fast-forward", "create"]);

/** What a forwarded command carries besides its words. */
export type Carried = {
  /** The text of each `--file`, by the name the command line now gives it. */
  texts: { name: string; text: string }[];
  /** The media those texts, the command's words or the draft link to, by the bare names their links now use. */
  media: { name: string; b64: string }[];
};

/** The largest total a command carries: a run call's body (base64) has to fit what the hub reads. */
export const CARRY_MAX_BYTES = 50 * 2 ** 20;

/** On the node: `argv` with each `--file` replaced by the name its text travels under, and the media links in those
 *  texts (and in a `radar pr` command's own words, resolved against `cwd`) pointed at bare names. `draft`, the PR
 *  draft's text and folder, is packed the same way. Throws when a file can't be read or a picture can't go. */
export function carry(
  argv: string[],
  cwd: string,
  draft?: { text: string; dir: string },
): { argv: string[]; carried: Carried; draft?: string } {
  const out = [...argv];
  const texts: Carried["texts"] = [];
  const media = new Map<string, Buffer>();
  const take = (p: ReturnType<typeof packMedia>) => {
    for (const f of p.files) media.set(f.name, f.bytes);
    return p.text;
  };
  for (let i = 0; i < out.length; i++) {
    const a = out[i] as string;
    const m = /^--file(?:=(.*))?$/s.exec(a);
    if (m) {
      const inline = m[1];
      const next = out[i + 1];
      const path = inline ?? (next !== undefined && !next.startsWith("--") ? next : undefined);
      if (path === undefined) continue;
      const abs = resolve(cwd, path);
      const name = `text-${texts.length}.md`;
      texts.push({ name, text: take(packMedia(readFileSync(abs, "utf8"), dirname(abs))) });
      if (inline !== undefined) out[i] = `--file=${name}`;
      else out[++i] = name;
      continue;
    }
    if (argv[0] === "pr") out[i] = take(packMedia(a, cwd));
  }
  const packedDraft = draft ? take(packMedia(draft.text, draft.dir)) : undefined;
  const total = [...media.values()].reduce((n, b) => n + b.length, 0) + texts.reduce((n, t) => n + t.text.length, 0);
  if (total > CARRY_MAX_BYTES)
    throw new Error(
      `the files this command sends come to ${(total / 2 ** 20).toFixed(1)} MiB, over the ${CARRY_MAX_BYTES / 2 ** 20} MiB a worker machine sends the hub: send fewer or smaller ones`,
    );
  return {
    argv: out,
    carried: { texts, media: [...media].map(([name, b]) => ({ name, b64: b.toString("base64") })) },
    ...(packedDraft !== undefined ? { draft: packedDraft } : {}),
  };
}

/** On the hub: the carried files written to a folder of their own, for the command to run in (`cwd`, null when it
 *  carried none), and `cleanup` to remove it. Refuses what the node's `carry` never sends: a `--file` that isn't one of
 *  the carried texts (a path on the hub), a name that could point elsewhere, a media link that leaves the folder. */
export function layOut(
  argv: string[],
  carried: Partial<Carried> | undefined,
): { cwd: string | null; cleanup: () => void; media: { name: string; bytes: Buffer }[] } {
  const texts = Array.isArray(carried?.texts) ? carried.texts : [];
  const media = Array.isArray(carried?.media) ? carried.media : [];
  const names = new Set(texts.map((t) => t.name));
  for (let i = 0; i < argv.length; i++) {
    const m = /^--file(?:=(.*))?$/s.exec(argv[i] as string);
    if (!m) continue;
    const v = m[1] ?? argv[i + 1];
    if (v !== undefined && !names.has(v)) throw new Error(`--file ${v}: a worker machine's file travels with the command`);
  }
  for (const t of texts)
    if (!/^text-\d+\.md$/.test(String(t.name)) || typeof t.text !== "string") throw new Error("a carried text is malformed");
  for (const f of media)
    if (!isPackedName(String(f.name)) || typeof f.b64 !== "string")
      throw new Error(`a carried file's name ${String(f.name)} isn't one Radar gives`);
  const files = media.map((f) => ({ name: f.name, bytes: Buffer.from(f.b64, "base64") }));
  if (!texts.length && !files.length) return { cwd: null, cleanup: () => {}, media: [] };
  const dir = mkdtempSync(join(tmpdir(), "radar-forwarded-"));
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  try {
    for (const t of texts) writeFileSync(join(dir, t.name), t.text);
    for (const f of files) writeFileSync(join(dir, f.name), f.bytes);
    const inside = (s: string) => mediaRefs(s, dir).every((r) => r.path.startsWith(dir + sep));
    if (!texts.every((t) => inside(t.text)) || !argv.every(inside))
      throw new Error("a carried text links to a file outside what it carried");
  } catch (e) {
    cleanup();
    throw e;
  }
  return { cwd: dir, cleanup, media: files };
}

/** On the hub: a carried PR draft, written where the hub's own drafts are, with the media it links to beside it. */
export function writeCarriedDraft(path: string, text: string, media: { name: string; bytes: Buffer }[]): void {
  mkdirSync(dirname(path), { recursive: true });
  for (const f of media) writeFileSync(join(dirname(path), f.name), f.bytes);
  writeFileSync(path, text);
}
