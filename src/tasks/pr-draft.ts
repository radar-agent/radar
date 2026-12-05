// The pull request a code ticket would open, written by its worker before the code and kept true as the work changes
// (docs/ARCHITECTURE.md, "The development loop"). It lives beside the ticket's context file; it's what the person sees
// in the review entry and what "open the PR" publishes, so nothing reaches the forge that the person hasn't seen.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Home } from "../lib/home.ts";
import { readLayered } from "../lib/layers.ts";

export const draftPath = (h: Home, id: string) => join(h.context, `${id}.pr.md`);

/** The draft: its first line is `# <title>`, the rest is the body. Null when there's none yet. */
export function readDraft(h: Home, id: string): { title: string; body: string } | null {
  const p = draftPath(h, id);
  if (!existsSync(p)) return null;
  const text = readFileSync(p, "utf8").replace(/^﻿/, "").trim();
  const m = /^#\s+(.+)\n+([\s\S]*)$/.exec(text);
  if (!m) return null;
  return { title: (m[1] as string).trim(), body: (m[2] as string).trim() };
}

/** Saves a draft written elsewhere (a worker on another machine sends its draft with its hand-back). */
export function writeDraft(h: Home, id: string, text: string): void {
  mkdirSync(h.context, { recursive: true });
  writeFileSync(draftPath(h, id), text);
}

/** How a repo's PRs are written: the person's own file for it (~/.radar/prs/<repo>.md), else Radar's default. */
export const conventionsFor = (h: Home, repo: string): string =>
  (readLayered(h, "prs", `${repo}.md`) ?? readLayered(h, "prs", "default.md") ?? "").trim();
