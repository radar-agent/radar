// Queries for src/tasks/streams.ts: what resolving a ticket's stream reads (its PRs, its parent epic), the tickets a
// stream count walks, and the repos' pool sizes. Labels come back parsed.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";

/** A PR's branches, for matching a stream by base. */
export function prBranchesOf(db: Db, ticket: string): { key: string; head_ref: string | null; base_ref: string | null }[] {
  return stmt(db, "SELECT key, head_ref, base_ref FROM prs WHERE ticket = ?").all(ticket) as {
    key: string;
    head_ref: string | null;
    base_ref: string | null;
  }[];
}

export const StreamRef = Type.Object({
  id: Type.String(),
  stream: Type.Union([Type.String(), Type.Null()]),
  labels: Type.Array(Type.String()),
});
export type StreamRef = Static<typeof StreamRef>;

const ref = (r: { id: string; stream: string | null; labels: string } | undefined): StreamRef | undefined =>
  r && { id: r.id, stream: r.stream, labels: JSON.parse(r.labels) as string[] };

/** A ticket's own stream choice and labels. */
export function streamRefOf(db: Db, id: string): StreamRef | undefined {
  return ref(
    stmt(db, "SELECT id, stream, labels FROM tickets WHERE id = ?").get(id) as
      | { id: string; stream: string | null; labels: string }
      | undefined,
  );
}

/** The parent (by a parent_of edge) of `id`: its stream choice and labels. */
export function parentStreamRefOf(db: Db, id: string): StreamRef | undefined {
  return ref(
    stmt(
      db,
      "SELECT t.id, t.stream, t.labels FROM relations r JOIN tickets t ON t.id = r.src WHERE r.dst = ? AND r.kind = 'parent_of' LIMIT 1",
    ).get(id) as { id: string; stream: string | null; labels: string } | undefined,
  );
}

/** What streamOf reads of a ticket. */
export type StreamTicketRow = {
  id: string;
  title: string;
  labels: string[];
  base: string | null;
  repo: string | null;
  stream: string | null;
};

const parsed = <T extends { labels: string }>(rows: T[]) =>
  rows.map((t) => ({ ...t, labels: JSON.parse(t.labels as unknown as string) as string[] }));

/** Tickets being worked now. */
export function busyStreamTickets(db: Db): StreamTicketRow[] {
  return parsed(
    stmt(
      db,
      "SELECT id, title, labels, base, repo, stream FROM tickets WHERE status = 'in_progress' AND claimed_by IS NOT NULL",
    ).all() as (Omit<StreamTicketRow, "labels"> & {
      labels: string;
    })[],
  );
}

/** Every open ticket, with its status. */
export function openStreamTickets(db: Db): (StreamTicketRow & { status: string; claimed_by: string | null })[] {
  return parsed(
    stmt(
      db,
      "SELECT id, title, labels, base, repo, stream, status, claimed_by FROM tickets WHERE status NOT IN ('done','cancelled')",
    ).all() as (Omit<StreamTicketRow, "labels"> & { labels: string; status: string; claimed_by: string | null })[],
  );
}

/** Every open ticket in a repo. */
export function openRepoStreamTickets(db: Db): StreamTicketRow[] {
  return parsed(
    stmt(
      db,
      "SELECT id, title, labels, base, repo, stream FROM tickets WHERE repo IS NOT NULL AND status NOT IN ('done','cancelled')",
    ).all() as (Omit<StreamTicketRow, "labels"> & { labels: string })[],
  );
}

/** A repo's pool size, or undefined when there's no such repo. */
export function repoPoolSize(db: Db, repo: string): number | undefined {
  return (stmt(db, "SELECT pool_size FROM repos WHERE name = ?").get(repo) as { pool_size: number } | undefined)?.pool_size;
}

/** Every repo's pool size. */
export function repoPoolSizes(db: Db): { name: string; pool_size: number }[] {
  return stmt(db, "SELECT name, pool_size FROM repos").all() as { name: string; pool_size: number }[];
}
