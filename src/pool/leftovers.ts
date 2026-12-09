// What a ticket's workers leave in Docker outside the checkout's compose project: containers a worker started itself
// (`docker run --name rd-<id>-pg`), stacks a repo's scripts name for the ticket (`rd-<id>-qa`), with their anonymous
// volumes, and images tagged for the ticket (`app:preview-<id>`). A container or image names a ticket when one of its
// name's words is a ticket's id or the six characters after `rd-`, and that ticket is in the database: nothing that
// names no ticket of Radar's is touched.
//
//   - on a checkout's release, its ticket's containers and stacks go, with their anonymous volumes;
//   - on the Docker check (every ten minutes at most, src/pool/docker.ts) and at start-up, the containers and stacks of
//     any ticket no checkout holds go, and so do images tagged for a ticket that's closed (done or cancelled), and
//     unused volumes of compose projects Radar named (a checkout's `radar-<repo>-s<n>`, or one naming a ticket).
//
// Named volumes outside those projects, untagged-for-a-ticket images, and anything still in use are left alone: they
// may be the person's.
import { spawnSync } from "node:child_process";
import type { Db } from "../data/db.ts";
import * as slots from "../data/tables/slots.ts";
import * as tickets from "../data/tables/tickets.ts";
import type { Logger } from "../lib/log.ts";

const SLOT_PROJECT = /^radar-.+-s\d+$/;

/** A checkout's compose project (its COMPOSE_PROJECT_NAME): services are reused per checkout, never made per ticket. */
export const composeProject = (repo: string, idx: number): string => `radar-${repo}-s${idx}`.replace(/[^a-z0-9_-]/g, "-");
const CLOSED = new Set(["done", "cancelled"]);

type Container = { id: string; name: string; project: string };
type Image = { ref: string };
type Volume = { name: string; project: string };

/** The ticket ids a Docker name could stand for: each full `rd-xxxxxx`, and each six-character word as `rd-<word>`. */
export function idsIn(name: string): string[] {
  const out = new Set<string>();
  for (const m of name.toLowerCase().matchAll(/rd-[a-z0-9]{6}(?![a-z0-9])/g)) out.add(m[0]);
  for (const w of name.toLowerCase().split(/[^a-z0-9]+/)) if (w.length === 6) out.add(`rd-${w}`);
  return [...out];
}

/** The ticket of Radar's a name stands for, if any (the first that exists). */
function ticketNamed(db: Db, name: string): tickets.TicketRow | undefined {
  for (const id of idsIn(name)) {
    const t = tickets.get(db, id);
    if (t) return t;
  }
  return undefined;
}

const label = (labels: string, key: string): string =>
  labels
    .split(",")
    .map((kv) => kv.split("="))
    .find(([k]) => k === key)?.[1] ?? "";

function jsonLines<T>(args: string[]): T[] | null {
  const r = spawnSync("docker", args, { encoding: "utf8", timeout: 60_000 });
  if (r.status !== 0) return null;
  const rows: T[] = [];
  for (const line of (r.stdout ?? "").split("\n")) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line) as T);
    } catch {}
  }
  return rows;
}

function containers(): Container[] {
  return (jsonLines<{ ID?: string; Names?: string; Labels?: string }>(["ps", "--all", "--no-trunc", "--format", "{{json .}}"]) ?? []).map(
    (c) => ({ id: c.ID ?? "", name: c.Names ?? "", project: label(c.Labels ?? "", "com.docker.compose.project") }),
  );
}

function images(): Image[] {
  return (jsonLines<{ Repository?: string; Tag?: string }>(["image", "ls", "--format", "{{json .}}"]) ?? [])
    .filter((i) => i.Repository && i.Tag && i.Repository !== "<none>" && i.Tag !== "<none>")
    .map((i) => ({ ref: `${i.Repository}:${i.Tag}` }));
}

function unusedVolumes(): Volume[] {
  return (jsonLines<{ Name?: string; Labels?: string }>(["volume", "ls", "--filter", "dangling=true", "--format", "{{json .}}"]) ?? []).map(
    (v) => ({ name: v.Name ?? "", project: label(v.Labels ?? "", "com.docker.compose.project") }),
  );
}

function docker(args: string[], log: Logger, what: string): boolean {
  const r = spawnSync("docker", args, { encoding: "utf8", timeout: 120_000 });
  if (r.status === 0) return true;
  log.warn("docker.leftover_failed", `couldn't remove ${what}: ${(r.stderr ?? "").trim().split("\n").at(-1) ?? r.status}`);
  return false;
}

/** Removes containers (a stack's with `compose down`, others with `rm -f -v`) whose ticket `gone` says is finished
 *  with them. Returns what it removed: stack names and container names. */
function removeContainers(db: Db, log: Logger, gone: (t: tickets.TicketRow) => boolean): string[] {
  const removed: string[] = [];
  const all = containers();
  const stacks = new Set<string>();
  for (const c of all) {
    const t = ticketNamed(db, c.project || c.name);
    if (!t || !gone(t)) continue;
    if (c.project && !SLOT_PROJECT.test(c.project)) stacks.add(c.project);
    else if (!c.project && docker(["rm", "--force", "--volumes", c.id || c.name], log, `container ${c.name}`)) removed.push(c.name);
  }
  for (const p of stacks) if (docker(["compose", "-p", p, "down", "--volumes", "--remove-orphans"], log, `stack ${p}`)) removed.push(p);
  return removed;
}

/** On a checkout's release: the ticket's own containers and stacks, with their anonymous volumes. Never throws. */
export function removeTicketContainers(db: Db, ticket: string, log: Logger): string[] {
  try {
    const removed = removeContainers(db, log, (t) => t.id === ticket);
    if (removed.length) log.info("docker.leftovers", `removed what ${ticket} left running: ${removed.join(", ")}`);
    return removed;
  } catch {
    return [];
  }
}

export type Swept = { containers: string[]; images: string[]; volumes: string[] };

/** What no ticket needs any more: containers and stacks of tickets no checkout holds, images tagged for closed
 *  tickets, and unused volumes of Radar's compose projects. Never throws; does nothing where Docker isn't running. */
export function sweepLeftovers(db: Db, log: Logger): Swept {
  const out: Swept = { containers: [], images: [], volumes: [] };
  try {
    const leased = slots.poolSlotsNotFree(db);
    const held = new Set(leased.map((s) => s.ticket));
    const heldProjects = new Set(leased.map((s) => composeProject(s.repo, s.idx)));
    out.containers = removeContainers(db, log, (t) => !held.has(t.id) && t.status !== "in_progress");
    for (const i of images()) {
      const t = ticketNamed(db, i.ref.split("/").at(-1) ?? i.ref);
      if (t && CLOSED.has(t.status) && docker(["image", "rm", i.ref], log, `image ${i.ref}`)) out.images.push(i.ref);
    }
    for (const v of unusedVolumes()) {
      if (!v.project) continue;
      const t = SLOT_PROJECT.test(v.project) ? undefined : ticketNamed(db, v.project);
      const ours = SLOT_PROJECT.test(v.project) ? !heldProjects.has(v.project) : !!t && !held.has(t.id) && t.status !== "in_progress";
      if (ours && docker(["volume", "rm", v.name], log, `volume ${v.name}`)) out.volumes.push(v.name);
    }
    const n = out.containers.length + out.images.length + out.volumes.length;
    if (n)
      log.info(
        "docker.leftovers",
        `removed what finished tickets left: ${[...out.containers, ...out.images, ...out.volumes.map((v) => `volume ${v}`)].join(", ")}`,
      );
  } catch {}
  return out;
}
