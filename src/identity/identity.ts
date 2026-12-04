// Identity: who Radar is (soul.md, persona.md, stance.md in your home) and what it knows about you. Nothing here needs
// to be filled in up front. Radar knows what it doesn't know yet (`gaps`), tells the roles that talk with you, and they
// fill it in as it comes up. They can update Radar's own identity too, once you've confirmed the change; the text a
// change replaces stays in the event log (no file copies), so any change can be undone.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Actor, type Db, event } from "../data/db.ts";
import { identityChange, identityChanges, lastEventSeq, newestMeBelief } from "../data/queries/identity.ts";
import * as beliefs from "../data/tables/beliefs.ts";
import * as notes from "../data/tables/notes.ts";
import * as repos from "../data/tables/repos.ts";
import * as voices from "../data/tables/voices.ts";
import type { Home } from "../lib/home.ts";
import { resolveFile } from "../lib/layers.ts";
import { durationMs, nowMs } from "../lib/time.ts";
import { MemoryError } from "../memory/notes.ts";

export const IDENTITY = ["soul", "persona", "stance"] as const;
export type IdentityFile = (typeof IDENTITY)[number];

const fileOf = (home: Home, name: IdentityFile) => join(home.root, `${name}.md`);

export function showIdentity(home: Home, name: IdentityFile): { text: string; layer: "home" | "app" | "project"; path: string } | null {
  const r = resolveFile(home, ".", `${name}.md`);
  return r ? { text: readFileSync(r.path, "utf8"), layer: r.layer, path: r.path } : null;
}

/** Replaces one of Radar's identity files in your home. The text it replaces goes into the event log (one row, no file
 * copies), so a change can be undone with restoreIdentity. */
export function setIdentity(db: Db, home: Home, actor: Actor, name: IdentityFile, text: string): { path: string; event: number } {
  if (!IDENTITY.includes(name)) throw new MemoryError(`identity files are ${IDENTITY.join(", ")}`);
  if (!text.trim())
    throw new MemoryError(`${name}.md can't be empty (to go back to the default: radar identity restore, or delete ${fileOf(home, name)})`);
  const path = fileOf(home, name);
  const previous = existsSync(path) ? readFileSync(path, "utf8") : null;
  writeFileSync(path, text.endsWith("\n") ? text : `${text}\n`);
  event(db, actor, "identity_updated", null, { file: `${name}.md`, previous, chars: text.length });
  return { path, event: lastEventSeq(db) };
}

export type IdentityChange = { seq: number; at: number; actor: string; file: string; chars: number };

/** Every identity change, newest first, from the event log. */
export function identityHistory(db: Db): IdentityChange[] {
  const rows = identityChanges(db);
  return rows.map((e) => {
    const p = JSON.parse(e.payload) as { file: string; chars: number };
    return { seq: e.seq, at: e.at, actor: e.actor, file: p.file, chars: p.chars };
  });
}

/** Puts back the text change #seq replaced (recorded as a change itself, so it can be undone too). When there was no
 * earlier text, removes your file so the app's default applies again. */
export function restoreIdentity(db: Db, home: Home, actor: Actor, seq: number): string {
  const e = identityChange(db, seq);
  if (!e) throw new MemoryError(`no identity change #${seq} (radar identity history)`);
  const p = JSON.parse(e.payload) as { file: string; previous: string | null };
  const name = p.file.replace(/\.md$/, "") as IdentityFile;
  if (p.previous !== null) {
    setIdentity(db, home, actor, name, p.previous);
    return `${p.file} is back to what it was before change #${seq}`;
  }
  const path = fileOf(home, name);
  const current = existsSync(path) ? readFileSync(path, "utf8") : null;
  rmSync(path, { force: true });
  event(db, actor, "identity_updated", null, { file: p.file, previous: current, chars: 0, restoredDefault: true });
  return `${p.file} removed: the app's default applies again`;
}

export type Gap = { what: string; how: string };

/** What Radar doesn't know yet about the person, their world, or who it should be for them. Code, from the records. */
export function gaps(db: Db, home: Home): Gap[] {
  const note = (id: string) => notes.count(db, { id }) > 0;
  const out: Gap[] = [];
  const meBeliefs = beliefs.count(db, { note: "me", valid_until: null });
  if (!note("me"))
    out.push({
      what: "who the person is: their name, role and what they're working on",
      how: 'radar create note --id me --kind person --title "<name>: <role>", then beliefs',
    });
  else if (meBeliefs < 3)
    out.push({
      what: "specifics about the person: current projects, how they like to work, their standards and pet peeves",
      how: 'radar create belief --note me --basis reported --evidence conversation:<date> --claim "…"',
    });
  else {
    const newest = newestMeBelief(db) ?? 0;
    if (nowMs() - newest > durationMs({ days: 120 }))
      out.push({
        what: "whether what you know about the person is still true (nothing new in four months)",
        how: "confirm or update beliefs on the me note",
      });
  }
  if (!note("goals"))
    out.push({
      what: "what they're aiming for: goals, priorities, what a good month looks like",
      how: 'radar create note --id goals --kind goals --title "Goals" --body "…"',
    });
  if (!note("org") && !note("team"))
    out.push({
      what: "who they work with: their organisation and team",
      how: 'radar create note --id org --kind org --title "…" (and --id team)',
    });
  if (!repos.count(db))
    out.push({
      what: "which repos Radar should work in",
      how: "suggest radar repo add <path> (the person runs it, or the interviewer does with them)",
    });
  if (!voices.count(db, { name: "radar" }))
    out.push({ what: "how Radar should sound when it writes as itself", how: 'radar voice describe radar "<what they want>"' });
  if (!existsSync(fileOf(home, "persona")))
    out.push({
      what: "who Radar should be for them (a name, a character), if they care; the default is fine if not",
      how: 'after they confirm the wording: radar identity set persona --text "…"',
    });
  return out;
}
