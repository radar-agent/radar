// The schema: core's migrations, each module's own (MODULE_SCHEMA), and the repair that adds what an edited migration
// left out. A migration is either positional (MIGRATIONS and a module's list, frozen: run by number) or named (a file
// of its own, run once by name: src/data/migrations/README.md). Only src/data/db.ts applies them (openDb); `radar
// doctor` reports and repairs drift.

import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { extname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { point } from "../lib/modules.ts";
import type { Db } from "./db.ts";

/** A migration that runs once by name: `name` is its file's, `<YYYYMMDD>-<slug>`, and `sql` what the file exports. */
export type Named = { name: string; sql: string };

const NAME = /^\d{8}-[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** `.ts` run from src/, `.js` from dist/: a folder's migrations are compiled with the code that reads them. */
const EXT = extname(fileURLToPath(import.meta.url));
const load = createRequire(import.meta.url);

/** The named migrations in `dir`, in name order. A folder that isn't there has none: tsc makes no dist/ folder for an
 *  empty one. A file of this tree's kind that isn't named `<YYYYMMDD>-<slug>` or doesn't export SQL is refused. */
export function namedMigrations(dir: URL): Named[] {
  const path = fileURLToPath(dir);
  if (!existsSync(path)) return [];
  return readdirSync(path)
    .filter((f) => extname(f) === EXT)
    .sort()
    .map((f) => {
      const name = f.slice(0, -EXT.length);
      if (!NAME.test(name)) throw new Error(`${join(path, f)}: a migration's file is named <YYYYMMDD>-<slug>${EXT}`);
      const sql = (load(join(path, f)) as { default?: unknown }).default;
      if (typeof sql !== "string" || !sql.trim()) throw new Error(`${join(path, f)}: a migration's file exports its SQL as default`);
      return { name, sql };
    });
}

/** Core's named migrations, applied after MIGRATIONS. */
export const CORE_MIGRATIONS = new URL("./migrations/", import.meta.url);

/** Where `schema_migrations` records each named migration that ran: core's by name, a module's as `<module>/<name>`.
 *  openDb makes it before the first named migration runs; it's in every fresh build too. */
export const LEDGER = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    at   INTEGER NOT NULL
  );
  `;

/** A module's tables: its positional migrations (a list, run once each in order, `module_migrations` keeping how far
 *  it got; frozen) and its folder of named ones (`new URL("./data/migrations/", import.meta.url)`, run after them).
 *  A module's tables are its own: no core table refers to them, and a removed module's stay, unread. */
export const MODULE_SCHEMA = point<string[] | URL>("schema");

export type ModuleMigrations = { positional: string[]; named: Named[] };

/** Each loaded module's migrations, by module id, in load order. */
export function moduleMigrations(): [string, ModuleMigrations][] {
  const by = new Map<string, ModuleMigrations>();
  for (const o of MODULE_SCHEMA.owned()) {
    const m = by.get(o.module) ?? { positional: [], named: [] };
    if (o.item instanceof URL) m.named.push(...namedMigrations(o.item));
    else m.positional.push(...o.item);
    by.set(o.module, m);
  }
  return [...by];
}

/** Every migration a fresh database gets, in the order openDb applies them: core's positional, the ledger, core's
 *  named, then each loaded module's positional and named. */
const allMigrations = () => [
  ...MIGRATIONS,
  LEDGER,
  ...namedMigrations(CORE_MIGRATIONS).map((m) => m.sql),
  ...moduleMigrations().flatMap(([, m]) => [...m.positional, ...m.named.map((n) => n.sql)]),
];

/** Frozen: a new core migration is a file of its own in src/data/migrations/ (test/named-migrations.test.ts). */
export const MIGRATIONS: string[] = [
  // 1: tickets, relations, events, repos, slots.
  `
  CREATE TABLE tickets (
    id               TEXT PRIMARY KEY,               -- 'rd-xxxxxx', short and collision-checked
    title            TEXT NOT NULL,
    type             TEXT NOT NULL DEFAULT 'task',   -- task | bug | epic | chore
    status           TEXT NOT NULL DEFAULT 'todo',   -- backlog | todo | in_progress | review | done | cancelled
    priority         INTEGER NOT NULL DEFAULT 2,     -- 0 (urgent) .. 4 (someday)
    repo             TEXT,                           -- the repo a code ticket works in (repos.name)
    base             TEXT,                           -- branch to start from; repo default when null
    branch           TEXT,                           -- stable branch name, set once: never renamed on retry
    brief            TEXT NOT NULL DEFAULT '',       -- what to do: small, high-signal
    handoff          TEXT NOT NULL DEFAULT '',       -- latest "what happened / what's next" from whoever worked it
    acceptance       TEXT NOT NULL DEFAULT '[]',     -- JSON [{text, done}]
    labels           TEXT NOT NULL DEFAULT '[]',     -- JSON [string]
    assignee         TEXT,                           -- human owner, if any
    claimed_by       TEXT,                           -- worker holding the lease
    claim_epoch      INTEGER NOT NULL DEFAULT 0,     -- fencing token: bumped on every claim
    lease_expires_at INTEGER,                        -- ms epoch; a lease past this is stale
    attempts         INTEGER NOT NULL DEFAULT 0,     -- consecutive failed starts or expired leases
    last_error       TEXT,
    defer_until      INTEGER,
    close_reason     TEXT,
    created_by       TEXT NOT NULL,
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL
  );
  CREATE INDEX tickets_status ON tickets (status, priority, created_at);

  CREATE TABLE relations (
    src        TEXT NOT NULL REFERENCES tickets(id),
    dst        TEXT NOT NULL REFERENCES tickets(id),
    kind       TEXT NOT NULL,  -- blocks | parent_of | related | discovered_from | duplicates | supersedes
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (src, dst, kind),
    CHECK (src <> dst)
  );
  CREATE INDEX relations_dst ON relations (dst, kind);

  CREATE TABLE events (
    seq        INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket     TEXT,
    actor      TEXT NOT NULL,   -- human:<name> | agent:<worker> | conductor | cli
    kind       TEXT NOT NULL,
    payload    TEXT NOT NULL DEFAULT '{}',
    at         INTEGER NOT NULL
  );
  CREATE INDEX events_ticket ON events (ticket, seq);
  CREATE TRIGGER events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
  CREATE TRIGGER events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;

  CREATE TABLE repos (
    name        TEXT PRIMARY KEY,
    path        TEXT NOT NULL UNIQUE,  -- the user's own clone; slots are worktrees of it
    pool_size   INTEGER NOT NULL CHECK (pool_size BETWEEN 1 AND 32),
    base        TEXT NOT NULL,          -- default branch new work starts from
    install     TEXT,                   -- JSON argv, run only when the lockfile fingerprint changes
    lockfiles   TEXT NOT NULL DEFAULT '["pnpm-lock.yaml","package-lock.json","yarn.lock","bun.lock","uv.lock","Cargo.lock"]',
    fetch       INTEGER NOT NULL DEFAULT 1,
    created_at  INTEGER NOT NULL
  );

  CREATE TABLE slots (
    repo         TEXT NOT NULL REFERENCES repos(name),
    idx          INTEGER NOT NULL,
    path         TEXT NOT NULL UNIQUE,
    state        TEXT NOT NULL DEFAULT 'free',  -- free | leased | broken
    ticket       TEXT UNIQUE REFERENCES tickets(id),
    leased_at    INTEGER,
    deps_print   TEXT,                           -- lockfile fingerprint the slot's install was made from
    broken_why   TEXT,
    last_used_at INTEGER,
    PRIMARY KEY (repo, idx)
  );
  `,
  // 2: workers: one row per claim that got a process, so the conductor can find and tidy its tab.
  `
  CREATE TABLE workers (
    ticket     TEXT NOT NULL REFERENCES tickets(id),
    epoch      INTEGER NOT NULL,
    tab_id     TEXT,
    pane_id    TEXT,
    cwd        TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    ended_at   INTEGER,
    outcome    TEXT,
    tab_closed INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (ticket, epoch)
  );
  `,
  // 3: repo remotes and publishing.
  `
  ALTER TABLE repos ADD COLUMN fetch_remote  TEXT NOT NULL DEFAULT 'origin';
  ALTER TABLE repos ADD COLUMN push_remote   TEXT;                              -- null: never push
  ALTER TABLE repos ADD COLUMN push_on       TEXT NOT NULL DEFAULT 'never';     -- never | review | done
  ALTER TABLE repos ADD COLUMN branch_prefix TEXT NOT NULL DEFAULT 'radar/';
  ALTER TABLE repos ADD COLUMN updated_at    INTEGER;
  `,
  // 4: memory (notes, beliefs, rules, journal, sources), voices, learning (edits, drafts, deltas), usage, search.
  `
  CREATE TABLE notes (
    id         TEXT PRIMARY KEY,            -- slug, e.g. 'pricing-rework'
    kind       TEXT NOT NULL,               -- thread | person | topic | project | customer | ... (free, lower-case)
    title      TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'active',  -- active | dormant | closed
    body       TEXT NOT NULL DEFAULT '',    -- markdown
    links      TEXT NOT NULL DEFAULT '[]',  -- refs
    review_by  INTEGER,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE beliefs (
    id            TEXT PRIMARY KEY,         -- '<note>#b<n>'
    note          TEXT NOT NULL REFERENCES notes(id),
    claim         TEXT NOT NULL,
    basis         TEXT NOT NULL,            -- observed | reported | inferred | confirmed
    evidence      TEXT NOT NULL,            -- JSON refs, at least one
    rests_on      TEXT NOT NULL DEFAULT '[]',
    valid_from    INTEGER NOT NULL,         -- when it became true (as_of)
    valid_until   INTEGER,                  -- when it stopped being true; null = still holds
    recorded_at   INTEGER NOT NULL,         -- when Radar learned it (bitemporal)
    superseded_by TEXT,
    created_by    TEXT NOT NULL
  );
  CREATE INDEX beliefs_note ON beliefs (note);

  CREATE TABLE rules (
    id               TEXT PRIMARY KEY,      -- 'ru-xxxxxx'
    statement        TEXT NOT NULL,
    domain           TEXT NOT NULL,         -- code | comms | docs | process | research | ...
    scope            TEXT NOT NULL DEFAULT 'global',  -- global | project:x | repo:x | voice:x | path:<glob>
    strength         TEXT NOT NULL DEFAULT 'prefer',  -- must | prefer | avoid
    kind             TEXT NOT NULL DEFAULT 'preference', -- ruling | preference | habit
    status           TEXT NOT NULL DEFAULT 'candidate',  -- candidate | proposed | accepted | retired
    source           TEXT NOT NULL,         -- explicit_ruling | repeated_edit | single_remark | inferred | imported
    evidence         TEXT NOT NULL DEFAULT '[]',
    counter_evidence TEXT NOT NULL DEFAULT '[]',
    applied_count    INTEGER NOT NULL DEFAULT 0,
    overridden_count INTEGER NOT NULL DEFAULT 0,
    last_applied     INTEGER,
    superseded_by    TEXT,
    journal          TEXT,
    created_by       TEXT NOT NULL,
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL
  );
  CREATE INDEX rules_scope ON rules (status, domain, scope);

  CREATE TABLE journal (
    id         TEXT PRIMARY KEY,            -- 'd-...', 'r-...', 'x-...' or 'jn-xxxxxx'
    type       TEXT NOT NULL,               -- decision | ruling | experiment
    title      TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'accepted', -- proposed | accepted | superseded | rejected | running | concluded
    context    TEXT NOT NULL DEFAULT '',
    options    TEXT NOT NULL DEFAULT '[]',
    choice     TEXT NOT NULL DEFAULT '',
    why        TEXT NOT NULL DEFAULT '',
    check_     TEXT NOT NULL DEFAULT '',
    decided_by TEXT,
    body       TEXT NOT NULL DEFAULT '',
    date       INTEGER NOT NULL,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE sources (
    id         TEXT PRIMARY KEY,            -- 'src-xxxxxx' or a slug
    kind       TEXT NOT NULL,               -- meeting | document | chat | import | url | edit | ...
    title      TEXT NOT NULL,
    path       TEXT,                        -- the raw file under <home>/sources
    url        TEXT,
    meta       TEXT NOT NULL DEFAULT '{}',
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE voices (
    name        TEXT PRIMARY KEY,
    description TEXT NOT NULL DEFAULT '',
    card        TEXT NOT NULL DEFAULT '{}', -- {traits[], do[], dont[], lexicon[], notes}
    stats       TEXT NOT NULL DEFAULT '{}', -- stylometrics of its corpus (code-computed)
    created_by  TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  );
  CREATE TABLE voice_examples (
    id         TEXT PRIMARY KEY,
    voice      TEXT NOT NULL REFERENCES voices(name) ON DELETE CASCADE,
    text       TEXT NOT NULL,
    source     TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE edits (
    id           TEXT PRIMARY KEY,          -- 'ed-xxxxxx'
    domain       TEXT NOT NULL,             -- code | comms | docs
    scope        TEXT NOT NULL DEFAULT 'global', -- where a lesson from it applies (repo:x, voice:x, ...)
    context      TEXT,                      -- ref: ticket, draft, voice
    before       TEXT NOT NULL,
    after        TEXT NOT NULL,
    created_by   TEXT NOT NULL,
    created_at   INTEGER NOT NULL,
    processed_at INTEGER                    -- the sleep pass has mined it
  );

  CREATE TABLE drafts (
    id          TEXT PRIMARY KEY,           -- 'dr-xxxxxx'
    voice       TEXT,
    style       TEXT,
    kind        TEXT NOT NULL,              -- message | email | doc | post | ...
    brief       TEXT NOT NULL,
    path        TEXT NOT NULL,
    text        TEXT NOT NULL,              -- what Radar wrote (the edit baseline)
    status      TEXT NOT NULL DEFAULT 'draft', -- draft | final | discarded
    created_by  TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    finished_at INTEGER
  );

  CREATE TABLE deltas (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    run        TEXT NOT NULL,               -- the sleep pass that proposed it
    op         TEXT NOT NULL,               -- add_rule | add_evidence | promote | retire | invalidate | flag
    target     TEXT,
    payload    TEXT NOT NULL DEFAULT '{}',
    evidence   TEXT NOT NULL DEFAULT '[]',
    status     TEXT NOT NULL DEFAULT 'applied', -- applied | proposed | rejected
    created_at INTEGER NOT NULL
  );

  CREATE TABLE usage (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    at          INTEGER NOT NULL,
    harness     TEXT NOT NULL,
    role        TEXT NOT NULL,
    ticket      TEXT,
    model       TEXT,
    input       INTEGER NOT NULL DEFAULT 0,
    output      INTEGER NOT NULL DEFAULT 0,
    cache_read  INTEGER NOT NULL DEFAULT 0,
    cache_write INTEGER NOT NULL DEFAULT 0,
    cost_usd    REAL NOT NULL DEFAULT 0,
    context_tokens INTEGER,                 -- the compiled starting context, estimated
    ms          INTEGER
  );

  CREATE TABLE job_runs (
    job    TEXT NOT NULL,
    at     INTEGER NOT NULL,
    status TEXT NOT NULL,
    note   TEXT
  );

  ALTER TABLE tickets ADD COLUMN role TEXT;  -- coder | researcher | writer | analyst | … (null: coder with a repo, else researcher)

  CREATE VIRTUAL TABLE search USING fts5(kind UNINDEXED, ref UNINDEXED, title, body, tokenize = 'porter unicode61');
  `,
  // 5: asks: questions Radar puts to the person, with options and a recommendation.
  `
  CREATE TABLE asks (
    id          TEXT PRIMARY KEY,          -- 'ask-xxxxxx'
    ticket      TEXT REFERENCES tickets(id),  -- the work waiting on the answer, if any
    question    TEXT NOT NULL,
    why         TEXT NOT NULL DEFAULT '',  -- why it needs the person (not something Radar can decide)
    options     TEXT NOT NULL DEFAULT '[]',-- JSON [{choice, cost?, risk?}]
    recommend   INTEGER,                   -- index into options, or null
    context     TEXT NOT NULL DEFAULT '[]',-- refs and paths with the full story
    status      TEXT NOT NULL DEFAULT 'open', -- open | answered | withdrawn
    answer      TEXT,
    choice      INTEGER,                   -- the option chosen, when it was one
    asked_by    TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    answered_by TEXT,
    answered_at INTEGER
  );
  CREATE INDEX asks_status ON asks (status, created_at);
  `,
  // 6: snoozed inbox items.
  `
  CREATE TABLE snoozes (
    kind  TEXT NOT NULL,
    id    TEXT NOT NULL,
    until INTEGER NOT NULL,
    by    TEXT NOT NULL,
    PRIMARY KEY (kind, id)
  );
  `,
  // 7: why a checkout's last dependency install failed, so `radar now` can say so (cleared by the next success).
  `
  ALTER TABLE slots ADD COLUMN deps_error TEXT;
  ALTER TABLE slots ADD COLUMN deps_error_at INTEGER;
  `,
  // 8: read positions in the event log (the lead's: what it has already been told about).
  `
  CREATE TABLE cursors (name TEXT PRIMARY KEY, seq INTEGER NOT NULL);
  `,
  // 9: pull requests Radar looks after (kind 'ours' or 'review'), and pr_items: what's been handled on each and how
  // many rounds each finding has survived.
  `
  CREATE TABLE prs (
    key        TEXT PRIMARY KEY,          -- owner/name#number
    owner      TEXT NOT NULL,
    name       TEXT NOT NULL,
    number     INTEGER NOT NULL,
    kind       TEXT NOT NULL,             -- ours | review
    repo       TEXT REFERENCES repos(name),
    ticket     TEXT REFERENCES tickets(id),
    node_id    TEXT,
    title      TEXT NOT NULL DEFAULT '',
    url        TEXT NOT NULL DEFAULT '',
    head_ref   TEXT,
    head_sha   TEXT,
    base_ref   TEXT,
    state      TEXT NOT NULL DEFAULT 'OPEN',  -- OPEN | MERGED | CLOSED
    fingerprint TEXT,
    status     TEXT NOT NULL DEFAULT '{}',    -- JSON: the last read's summary (settled, open items, checks)
    adopted_by TEXT,                          -- who handed it to Radar, when it isn't Radar's own branch
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE pr_items (
    pr       TEXT NOT NULL REFERENCES prs(key),
    item     TEXT NOT NULL,                -- check:<name>:<sha> | thread:<id>:<last comment> | conflict:<sha> | review:<id>
    rounds   INTEGER NOT NULL DEFAULT 0,   -- rounds it was handed to a worker
    disposition TEXT,                      -- fixed | replied | skipped | escalated | draft
    note     TEXT,
    at       INTEGER NOT NULL,
    PRIMARY KEY (pr, item)
  );
  `,
  // 10: metadata for each secret in the vault; never the value.
  `
  CREATE TABLE secrets (
    name         TEXT PRIMARY KEY,
    source       TEXT NOT NULL,              -- keychain | file | op | cmd
    ref          TEXT,                       -- op://… or the command, for references
    tail         TEXT NOT NULL DEFAULT '',   -- the last four characters, to tell two keys apart
    set_at       INTEGER NOT NULL,
    set_by       TEXT NOT NULL,
    last_used_at INTEGER
  );
  `,
  // 11: a source's content hash and whether its extraction ran; commitments: who owes what, by when, and where it was
  // said.
  `
  ALTER TABLE sources ADD COLUMN hash TEXT;
  ALTER TABLE sources ADD COLUMN extracted_at INTEGER;
  ALTER TABLE sources ADD COLUMN extract_error TEXT;
  CREATE UNIQUE INDEX sources_hash ON sources(hash) WHERE hash IS NOT NULL;
  CREATE TABLE commitments (
    id         TEXT PRIMARY KEY,
    text       TEXT NOT NULL,
    owner      TEXT NOT NULL,                -- who owes it, as named where it was said
    mine       INTEGER NOT NULL DEFAULT 0,   -- 1 when the person Radar works for owes it
    due_at     INTEGER,
    status     TEXT NOT NULL DEFAULT 'open', -- open | done | dropped
    source     TEXT REFERENCES sources(id),
    quote      TEXT NOT NULL DEFAULT '',     -- the line it came from
    ticket     TEXT REFERENCES tickets(id),
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    done_at    INTEGER
  );
  CREATE INDEX commitments_open ON commitments(status, due_at);
  `,
  // 12: the services Radar connects to: whether each works, as whom, and when it last did.
  `
  CREATE TABLE services (
    id             TEXT PRIMARY KEY,
    status         TEXT NOT NULL,          -- connected | error | not_connected
    account        TEXT,
    last_ok_at     INTEGER,
    last_error     TEXT,
    last_polled_at INTEGER,
    updated_at     INTEGER NOT NULL
  );
  `,
  // 13: each service's schedule: {days, from, to, everyMins}.
  `
  ALTER TABLE services ADD COLUMN settings TEXT NOT NULL DEFAULT '{}';
  `,
  // 14: how a worker's run ended, beyond its status: proceed (built it), narrow (built less, on purpose),
  // already-done, propose (the brief is wrong, or there's a better way), blocked (needs the person).
  `
  ALTER TABLE tickets ADD COLUMN outcome TEXT;
  `,
  // 15: risk and effort on every ticket (src/tasks/risk.ts), and a repo's own risk (full for a GMP or validated one).
  `
  ALTER TABLE tickets ADD COLUMN risk TEXT;
  ALTER TABLE tickets ADD COLUMN effort TEXT;
  ALTER TABLE tickets ADD COLUMN effort_why TEXT;
  ALTER TABLE repos ADD COLUMN risk TEXT NOT NULL DEFAULT 'standard';
  `,
  // 16: each worker run's tool calls, as signatures, for the stuck detector (src/policy/stuck.ts).
  `
  CREATE TABLE tool_calls (
    seq    INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket TEXT NOT NULL,
    epoch  INTEGER NOT NULL,
    sig    TEXT NOT NULL,
    what   TEXT NOT NULL,
    kind   TEXT NOT NULL,   -- call | progress | refused | reset
    at     INTEGER NOT NULL
  );
  CREATE INDEX tool_calls_run ON tool_calls(ticket, epoch, seq);
  `,
  // 17: a finding's fingerprint (a check's name, a file region, a reviewer), which the step-back triggers
  // (src/prs/stepback.ts) count by.
  `
  ALTER TABLE pr_items ADD COLUMN fingerprint TEXT;
  `,
  // 18: the review gate (src/review/gate.ts): one row per head reviewed, and every finding with its verdict and outcome.
  `
  CREATE TABLE review_runs (
    ticket   TEXT NOT NULL,
    head     TEXT NOT NULL,
    status   TEXT NOT NULL,          -- pass | blocked | stepback | secret | skipped
    blocking INTEGER NOT NULL DEFAULT 0,
    advisory INTEGER NOT NULL DEFAULT 0,
    at       INTEGER NOT NULL,
    note     TEXT,
    PRIMARY KEY (ticket, head)
  );
  CREATE TABLE findings (
    id          TEXT PRIMARY KEY,
    ticket      TEXT NOT NULL,
    head        TEXT NOT NULL,
    source      TEXT NOT NULL,       -- claude | codex | claude+codex
    path        TEXT NOT NULL,
    line        INTEGER,
    kind        TEXT NOT NULL,       -- correctness | security | simplicity
    severity    TEXT NOT NULL,
    summary     TEXT NOT NULL,
    scenario    TEXT NOT NULL DEFAULT '',
    verdict     TEXT NOT NULL,       -- confirmed | plausible | rejected
    reason      TEXT NOT NULL DEFAULT '',
    blocking    INTEGER NOT NULL,
    fingerprint TEXT NOT NULL,
    round       INTEGER,
    outcome     TEXT,                -- fixed | refuted | filed | duplicate
    outcome_why TEXT,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER
  );
  CREATE INDEX findings_ticket ON findings(ticket, fingerprint);
  `,
  // 19: a finding's class: a reusable name for the kind of mistake (src/review/learn.ts).
  `
  ALTER TABLE findings ADD COLUMN class TEXT;
  `,
  // 20: lanes: checkouts a repo sets aside for matching tickets, and each slot's lane (null: the repo's general ones).
  `
  ALTER TABLE repos ADD COLUMN lanes TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE slots ADD COLUMN lane TEXT;
  `,
  // 21: a PR finding handed to a round that hasn't run yet. Queuing a round marks items pending; `rounds` counts only
  // rounds that ran (src/prs/rounds.ts).
  `
  ALTER TABLE pr_items ADD COLUMN pending INTEGER NOT NULL DEFAULT 0;
  `,
  // 22: how work lands (src/pool/repos.ts landing): 'pr' or 'local'. A ticket's null means its epic's, lane's or repo's.
  `
  ALTER TABLE tickets ADD COLUMN land TEXT;
  ALTER TABLE repos ADD COLUMN land TEXT NOT NULL DEFAULT 'pr';
  `,
  // 23: a PR's shepherd switch: 1, Radar spends workers on it; 0, it's only read and shown.
  `
  ALTER TABLE prs ADD COLUMN shepherd INTEGER NOT NULL DEFAULT 1;
  `,
  // 24: a worker's route and the account it counts against, and a ticket's own model (`harness:model`).
  `
  ALTER TABLE workers ADD COLUMN route TEXT;
  ALTER TABLE workers ADD COLUMN account TEXT;
  ALTER TABLE tickets ADD COLUMN model TEXT;
  `,
  // 25: machines (src/machines/machines.ts): where workers run; `local` is this one. Workers and checkouts belong to one.
  `
  CREATE TABLE machines (
    name        TEXT PRIMARY KEY,
    kind        TEXT NOT NULL DEFAULT 'local',  -- local | node
    host        TEXT,
    enabled     INTEGER NOT NULL DEFAULT 1,
    max_workers INTEGER,                        -- null: the global maxWorkers
    cpus        INTEGER,
    ram_gb      REAL,
    vram_gb     REAL,
    gpu         TEXT,
    labels      TEXT NOT NULL DEFAULT '[]',
    notes       TEXT NOT NULL DEFAULT '',
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  );
  ALTER TABLE workers ADD COLUMN machine TEXT;
  ALTER TABLE slots ADD COLUMN machine TEXT NOT NULL DEFAULT 'local';
  `,
  // 26: each run's configuration, connection and effort (src/harness/routes.ts).
  `
  ALTER TABLE usage ADD COLUMN config TEXT;
  ALTER TABLE usage ADD COLUMN connection TEXT;
  ALTER TABLE usage ADD COLUMN effort TEXT;
  CREATE INDEX usage_connection ON usage (connection, at);
  `,
  // 27: messages for a running worker (radar tell; src/conductor/tell.ts), delivered between its steps.
  `
  CREATE TABLE worker_messages (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket       TEXT NOT NULL REFERENCES tickets(id),
    epoch        INTEGER NOT NULL,
    text         TEXT NOT NULL,
    sender       TEXT NOT NULL,
    at           INTEGER NOT NULL,
    delivered_at INTEGER
  );
  CREATE INDEX worker_messages_pending ON worker_messages (ticket, delivered_at);
  `,
  // 28: worker machines (src/node/): a node's token and offers, join codes, assignments, per-run tokens (tokens hashed),
  // and answers to idempotent requests.
  `
  ALTER TABLE machines ADD COLUMN token_hash TEXT;
  ALTER TABLE machines ADD COLUMN last_seen INTEGER;
  ALTER TABLE machines ADD COLUMN offers TEXT NOT NULL DEFAULT '{}';
  CREATE TABLE join_codes (
    hash       TEXT PRIMARY KEY,
    machine    TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at    INTEGER
  );
  CREATE TABLE assignments (
    ticket     TEXT NOT NULL REFERENCES tickets(id),
    epoch      INTEGER NOT NULL,
    machine    TEXT NOT NULL,
    start_sha  TEXT,
    created_at INTEGER NOT NULL,
    picked_at  INTEGER,
    PRIMARY KEY (ticket, epoch)
  );
  CREATE TABLE run_tokens (
    hash       TEXT PRIMARY KEY,
    ticket     TEXT NOT NULL,
    epoch      INTEGER NOT NULL,
    machine    TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE api_requests (
    key      TEXT PRIMARY KEY,
    response TEXT NOT NULL,
    at       INTEGER NOT NULL
  );
  `,
  // 29: a node's Radar version and why the hub refuses it work; whether the lead last heard it was online; per-repo
  // settings per machine; the machine a ticket last ran on (placement tries it first); and a run's spending limit.
  `
  ALTER TABLE machines ADD COLUMN version TEXT;
  ALTER TABLE machines ADD COLUMN refused TEXT;
  ALTER TABLE machines ADD COLUMN noted_online INTEGER;
  ALTER TABLE machines ADD COLUMN repo_settings TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE tickets ADD COLUMN last_machine TEXT;
  ALTER TABLE assignments ADD COLUMN spend_limit REAL;
  `,
  // 30: a repo's setup, up, health and down steps (src/pool/steps.ts); and which machines couldn't ready a repo's
  // checkouts, until when (src/machines/health.ts).
  `
  ALTER TABLE repos ADD COLUMN steps TEXT NOT NULL DEFAULT '{}';
  CREATE TABLE repo_health (
    machine  TEXT NOT NULL,
    repo     TEXT NOT NULL,
    step     TEXT NOT NULL,
    output   TEXT NOT NULL,
    failures INTEGER NOT NULL,
    at       INTEGER NOT NULL,
    retry_at INTEGER NOT NULL,
    PRIMARY KEY (machine, repo)
  );
  `,
  // 31: trunks (src/pool/trunk.ts): local branches that collect landed work and go to the remote as one PR;
  // repos.trunk_push; tickets.owns_trunk.
  `
  CREATE TABLE trunks (
    repo       TEXT NOT NULL,
    name       TEXT NOT NULL,
    base       TEXT NOT NULL,
    pr         TEXT,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (repo, name)
  );
  ALTER TABLE repos ADD COLUMN trunk_push TEXT NOT NULL DEFAULT 'ask';
  ALTER TABLE tickets ADD COLUMN owns_trunk TEXT;
  `,
  // 32: trunk_push defaults to fast-forward-after-land, and repos on 'ask' move to it.
  `
  UPDATE repos SET trunk_push = 'fast-forward-after-land' WHERE trunk_push = 'ask';
  `,
  // 33: workstreams (src/tasks/streams.ts). Each repo's lanes become streams holding the same checkouts; a slot's lane
  // becomes its stream; a ticket may name its stream.
  `
  CREATE TABLE streams (
    name       TEXT PRIMARY KEY,
    title      TEXT NOT NULL DEFAULT '',
    match      TEXT NOT NULL DEFAULT '{}',
    reserve    INTEGER NOT NULL DEFAULT 0,
    checkouts  TEXT NOT NULL DEFAULT '{}',
    lend       INTEGER NOT NULL DEFAULT 0,
    cap        INTEGER,
    priority   INTEGER NOT NULL DEFAULT 0,
    land       TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  INSERT INTO streams (name, match, checkouts, land, created_at, updated_at)
    SELECT json_extract(l.value, '$.name'),
      CASE WHEN json_extract(l.value, '$.match') IS NULL THEN '{}' ELSE json_object('titles', json_array(json_extract(l.value, '$.match'))) END,
      json_object(r.name, json_extract(l.value, '$.slots')),
      CASE WHEN json_extract(l.value, '$.pr') = 0 THEN 'local' END,
      CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000
    FROM repos r, json_each(r.lanes) l WHERE true
    ON CONFLICT(name) DO UPDATE SET checkouts = json_patch(streams.checkouts, excluded.checkouts);
  ALTER TABLE repos DROP COLUMN lanes;
  ALTER TABLE slots RENAME COLUMN lane TO stream;
  ALTER TABLE tickets ADD COLUMN stream TEXT;
  `,
  // 34: the usage ledger (src/usage/ledger.ts): each run's starting context by section, one row per model request and
  // one per tool call. Numbers only, no text. Each row carries its tags as they were when written (usageTags).
  `
  CREATE TABLE run_context (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL, ticket TEXT, epoch INTEGER,
    section TEXT NOT NULL, tokens INTEGER NOT NULL, items INTEGER,
    epic TEXT, stream TEXT, repo TEXT, role TEXT, config TEXT, connection TEXT, model TEXT, effort TEXT, machine TEXT, pr TEXT, kind TEXT
  );
  CREATE INDEX run_context_run ON run_context (ticket, epoch);
  CREATE INDEX run_context_at ON run_context (at);
  CREATE TABLE requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL, ticket TEXT, epoch INTEGER, session TEXT, seq INTEGER NOT NULL, parent_tool TEXT,
    ms INTEGER, ttft_ms INTEGER, model TEXT,
    input INTEGER NOT NULL DEFAULT 0, cache_read INTEGER NOT NULL DEFAULT 0, cache_write INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0,
    context INTEGER NOT NULL DEFAULT 0, tools INTEGER NOT NULL DEFAULT 0, compacted INTEGER NOT NULL DEFAULT 0,
    epic TEXT, stream TEXT, repo TEXT, role TEXT, config TEXT, connection TEXT, effort TEXT, machine TEXT, pr TEXT, kind TEXT,
    UNIQUE (session, seq)
  );
  CREATE INDEX requests_run ON requests (ticket, epoch);
  CREATE INDEX requests_at ON requests (at);
  CREATE INDEX requests_stream ON requests (stream, at);
  CREATE INDEX requests_repo ON requests (repo, at);
  CREATE INDEX requests_role ON requests (role, at);
  CREATE TABLE tool_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL, ticket TEXT, epoch INTEGER, session TEXT, request_seq INTEGER, parent_tool TEXT,
    tool TEXT NOT NULL, program TEXT, ms INTEGER, ok INTEGER, arg_tokens INTEGER NOT NULL DEFAULT 0, result_tokens INTEGER NOT NULL DEFAULT 0,
    epic TEXT, stream TEXT, repo TEXT, role TEXT, config TEXT, connection TEXT, model TEXT, effort TEXT, machine TEXT, pr TEXT, kind TEXT
  );
  CREATE INDEX tool_runs_run ON tool_runs (ticket, epoch);
  CREATE INDEX tool_runs_at ON tool_runs (at);
  CREATE INDEX tool_runs_stream ON tool_runs (stream, at);
  CREATE INDEX tool_runs_repo ON tool_runs (repo, at);
  CREATE INDEX tool_runs_role ON tool_runs (role, at);
  ALTER TABLE usage ADD COLUMN session TEXT;
  `,
  // 35: land_by: who lands local work once its review passes (a stream's null: the repo's); clears stale errors on
  // requeued tickets.
  `
  ALTER TABLE repos ADD COLUMN land_by TEXT NOT NULL DEFAULT 'lead';
  ALTER TABLE streams ADD COLUMN land_by TEXT;
  -- Unparking kept last_error, so tickets queued again and later shelved to backlog read as parked after failing. A
  -- ticket the release really parked has spent its attempts; one at 0 was requeued since.
  UPDATE tickets SET last_error = NULL WHERE status = 'backlog' AND attempts = 0 AND last_error IS NOT NULL;
  `,
  // 36: asks go up a chain, worker → lead → person. A ticket whose worker stopped to ask waits in review with outcome
  // 'asked' until its last ask is answered (src/inbox/asks.ts requeueAnswered); leaving review ends the wait.
  `
  CREATE TRIGGER tickets_asked_ends AFTER UPDATE OF status ON tickets WHEN NEW.outcome = 'asked' AND NEW.status <> 'review'
  BEGIN UPDATE tickets SET outcome = NULL WHERE id = NEW.id; END;
  UPDATE tickets SET outcome = 'asked' WHERE status = 'review' AND outcome IS NULL AND handoff LIKE 'Asked: %';
  -- Asks go worker → lead → person (src/inbox/asks.ts): who answers one now, and when and why it went on to the person.
  -- Asks already open are the person's, as they were.
  ALTER TABLE asks ADD COLUMN for_whom TEXT NOT NULL DEFAULT 'person';
  ALTER TABLE asks ADD COLUMN escalated_at INTEGER;
  ALTER TABLE asks ADD COLUMN escalated_why TEXT;
  `,
  // 37: a stream's intent (goal, milestone, done_when), autonomy (level, the person's ceiling, pin) and hold; and why a
  // ticket waits in backlog.
  `
  ALTER TABLE streams ADD COLUMN goal TEXT NOT NULL DEFAULT '';
  ALTER TABLE streams ADD COLUMN milestone TEXT NOT NULL DEFAULT '';
  ALTER TABLE streams ADD COLUMN done_when TEXT NOT NULL DEFAULT '';
  ALTER TABLE streams ADD COLUMN autonomy INTEGER;              -- 0-4; null: the default (config autonomy)
  ALTER TABLE streams ADD COLUMN autonomy_max INTEGER;          -- the person's ceiling; null: config autonomyMax
  ALTER TABLE streams ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0; -- the person set the level: the lead may lower it, not raise it
  ALTER TABLE streams ADD COLUMN held_why TEXT;                 -- held: starts nothing (null: not held)
  ALTER TABLE streams ADD COLUMN held_since INTEGER;
  ALTER TABLE streams ADD COLUMN held_until INTEGER;
  ALTER TABLE tickets ADD COLUMN backlog_why TEXT;
  `,
  // 38: what each request's window held, by category (src/usage/categories.ts): c_* add up to `context`; o_reasoning
  // and o_calls split its output (answers are the rest); null when the harness couldn't say. A tool call that loaded a
  // skill names it; run_context rows carry Radar's own session.
  `
  ALTER TABLE requests ADD COLUMN c_system INTEGER;
  ALTER TABLE requests ADD COLUMN c_schemas INTEGER;
  ALTER TABLE requests ADD COLUMN c_injected INTEGER;
  ALTER TABLE requests ADD COLUMN c_skills INTEGER;
  ALTER TABLE requests ADD COLUMN c_user INTEGER;
  ALTER TABLE requests ADD COLUMN c_tools INTEGER;
  ALTER TABLE requests ADD COLUMN c_reasoning INTEGER;
  ALTER TABLE requests ADD COLUMN c_answers INTEGER;
  ALTER TABLE requests ADD COLUMN o_reasoning INTEGER;
  ALTER TABLE requests ADD COLUMN o_calls INTEGER;
  ALTER TABLE tool_runs ADD COLUMN skill TEXT;
  CREATE INDEX tool_runs_skill ON tool_runs (skill, at) WHERE skill IS NOT NULL;
  ALTER TABLE run_context ADD COLUMN session TEXT;
  CREATE INDEX run_context_session ON run_context (session) WHERE session IS NOT NULL;
  CREATE INDEX requests_session ON requests (session, parent_tool, at);
  `,
  // 39: each machine's latest vitals and Docker reading, one row per machine (src/machines/vitals.ts); and each running
  // agent's live context, one row per running ticket, deleted on release (src/usage/live-context.ts).
  `
  CREATE TABLE machine_vitals (
    machine TEXT PRIMARY KEY,
    at      INTEGER NOT NULL,
    sample  TEXT NOT NULL DEFAULT '{}',
    spark   TEXT NOT NULL DEFAULT '[]',
    docker  TEXT
  );
  CREATE TABLE live_context (
    ticket   TEXT PRIMARY KEY,
    epoch    INTEGER NOT NULL,
    at       INTEGER NOT NULL,
    context  INTEGER NOT NULL DEFAULT 0,
    requests INTEGER NOT NULL DEFAULT 0,
    tokens   INTEGER NOT NULL DEFAULT 0,
    model    TEXT
  );
  `,
  // 40: each ledger row names its harness (from its configuration, else Claude's). A request's grain: one model
  // request, one turn, or one run's summary (its `usage` row's totals, linked by usage_id). A 'lead' row whose session
  // no lead-session note names becomes kind 'oneshot'.
  `
  ALTER TABLE requests ADD COLUMN harness TEXT NOT NULL DEFAULT 'claude';
  ALTER TABLE requests ADD COLUMN grain TEXT NOT NULL DEFAULT 'request';
  ALTER TABLE requests ADD COLUMN usage_id INTEGER;
  ALTER TABLE tool_runs ADD COLUMN harness TEXT NOT NULL DEFAULT 'claude';
  ALTER TABLE run_context ADD COLUMN harness TEXT;
  UPDATE requests SET harness = substr(config, 1, instr(config, '/') - 1) WHERE instr(COALESCE(config, ''), '/') > 1;
  UPDATE tool_runs SET harness = substr(config, 1, instr(config, '/') - 1) WHERE instr(COALESCE(config, ''), '/') > 1;
  UPDATE run_context SET harness = substr(config, 1, instr(config, '/') - 1) WHERE instr(COALESCE(config, ''), '/') > 1;
  CREATE INDEX requests_harness ON requests (harness, at);
  CREATE INDEX requests_usage ON requests (usage_id) WHERE usage_id IS NOT NULL;
  UPDATE requests SET kind = 'oneshot' WHERE kind = 'lead' AND (session IS NULL OR session NOT IN
    (SELECT json_extract(note, '$.id') FROM job_runs WHERE job = 'lead-session' AND json_valid(note)));
  UPDATE tool_runs SET kind = 'oneshot' WHERE kind = 'lead' AND (session IS NULL OR session NOT IN
    (SELECT json_extract(note, '$.id') FROM job_runs WHERE job = 'lead-session' AND json_valid(note)));
  UPDATE run_context SET kind = 'oneshot' WHERE kind = 'lead' AND (session IS NULL OR session NOT IN
    (SELECT json_extract(note, '$.id') FROM job_runs WHERE job = 'lead-session' AND json_valid(note)));
  `,
  // 41: the Herdr panes Radar opened (src/herdr/panes.ts), so the conductor's sweep can close each once its owner ended.
  `
  CREATE TABLE herdr_panes (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    pane_id        TEXT NOT NULL,
    workspace_id   TEXT NOT NULL,
    tab_id         TEXT,
    terminal_id    TEXT,
    label          TEXT,             -- the label Radar gave it; null: the rename failed
    kind           TEXT NOT NULL,    -- worker | job | node-viewer
    ticket         TEXT,             -- worker, node-viewer: the run's ticket and epoch
    epoch          INTEGER,
    job            TEXT,             -- job: its name (sleep, ingest)
    opened_at      INTEGER NOT NULL,
    owner_ended_at INTEGER,          -- node-viewer: when its run ended
    closed_at      INTEGER,
    closed_how     TEXT,             -- closed | gone | stop | server
    close_error    TEXT,
    close_tries    INTEGER NOT NULL DEFAULT 0,
    retry_at       INTEGER
  );
  CREATE INDEX herdr_panes_open ON herdr_panes (opened_at) WHERE closed_at IS NULL;
  CREATE INDEX herdr_panes_run ON herdr_panes (ticket, epoch);
  `,
  // 42: when a tool call's result came back, for the silence watchdog (src/conductor/silence.ts). Null: no result yet.
  `
  ALTER TABLE tool_calls ADD COLUMN done_at INTEGER;
  `,
  // 43: the process holding a checkout borrowed outside a run (src/pool/pool.ts), so one whose process died is freed.
  `
  ALTER TABLE slots ADD COLUMN holder_pid INTEGER;
  `,
  // 44: what starts a round on a PR (a JSON list of reviews, checks, conflicts; null: the prShepherdOn setting), and
  // the base build of a merged PR's merge commit as last read (JSON, src/prs/closeout.ts BaseBuild).
  `
  ALTER TABLE prs ADD COLUMN shepherd_on TEXT;
  ALTER TABLE prs ADD COLUMN base_build TEXT;
  `,
  // 45: a hold's scope (1: everything, PR follow-through included; 0: new work only) and who held it.
  `
  ALTER TABLE streams ADD COLUMN held_all INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE streams ADD COLUMN held_by TEXT;
  `,
  // 46: the outbox (src/services/outbox.ts): what a service would send that waits for the person's approval, and what
  // came of it.
  `
  CREATE TABLE outbox (
    id          TEXT PRIMARY KEY,   -- ob-…
    service     TEXT NOT NULL,
    action      TEXT NOT NULL,      -- the verb that sends it
    target      TEXT NOT NULL,      -- where it goes, for people: "a reply to Dana (Acme) on Intercom"
    context     TEXT,               -- what it answers, shown beside it
    text        TEXT NOT NULL,      -- what goes out: Radar's, or the person's edit of it
    original    TEXT NOT NULL,      -- what Radar wrote
    payload     TEXT NOT NULL,      -- JSON: what the service needs to send it besides the text
    link        TEXT,               -- where it is (the conversation, the thread)
    why         TEXT,               -- Radar's note to the person
    status      TEXT NOT NULL,      -- waiting | approved | sent | failed | returned | dropped
    asked_by    TEXT NOT NULL,
    ticket      TEXT,
    created_at  INTEGER NOT NULL,
    decided_by  TEXT,
    decided_at  INTEGER,
    note        TEXT,               -- the person's note when they sent it back
    result      TEXT                -- sent: where it went; failed: why
  );
  CREATE INDEX outbox_status ON outbox (status, created_at);
  `,
  // 47: checks the person leaves red in a repo (a JSON list of names; * matches any run of characters): the PR
  // follower reads them as not failing (src/prs/prs.ts).
  `
  ALTER TABLE repos ADD COLUMN ignore_checks TEXT NOT NULL DEFAULT '[]';
  `,
  // 48: how far each module's own migrations have run (MODULE_SCHEMA).
  `
  CREATE TABLE module_migrations (
    module  TEXT PRIMARY KEY,
    version INTEGER NOT NULL
  );
  `,
  // 49: the version of its role a run ran as, when an advisor chose one (src/roles/roles.ts, variants).
  `
  ALTER TABLE workers ADD COLUMN variant TEXT;
  `,
  // 50: what made a request when it wasn't the agent's own turn (a tool's own model call, a compaction, a cache
  // refresh), in its harness's words, from the harness's telemetry (src/harness/telemetry.ts).
  `
  ALTER TABLE requests ADD COLUMN via TEXT;
  `,
  // 51: stages (src/tasks/stages.ts): what a ticket was filed as, so code asks the stage and never the role; and on
  // each run, the role, stage and workflow it ran as (src/tasks/stage-roles.ts). A ticket's role that is its stage's
  // default is the same as none, so a workflow's binding reaches work already filed.
  `
  ALTER TABLE tickets ADD COLUMN stage TEXT;
  ALTER TABLE workers ADD COLUMN role TEXT;
  ALTER TABLE workers ADD COLUMN stage TEXT;
  ALTER TABLE workers ADD COLUMN workflow TEXT;
  UPDATE tickets SET stage = CASE
      WHEN role = 'shepherd' THEN 'pr-round'
      WHEN role = 'pr-reviewer' THEN 'pr-review'
      WHEN role = 'stepback' THEN 'stepback'
      WHEN role = 'planner' AND EXISTS (SELECT 1 FROM json_each(labels) WHERE value LIKE 'ticket:%') THEN 'plan'
      WHEN role = 'stream-planner' AND EXISTS (SELECT 1 FROM json_each(labels) WHERE value = 'plan-pass') THEN 'stream-plan'
    END
   WHERE role IN ('shepherd', 'pr-reviewer', 'stepback', 'planner', 'stream-planner');
  UPDATE workers SET
    role = (SELECT COALESCE(t.role, CASE WHEN t.repo IS NULL THEN 'researcher' ELSE 'coder' END) FROM tickets t WHERE t.id = workers.ticket),
    stage = (SELECT COALESCE(t.stage, CASE WHEN t.repo IS NULL THEN 'research' ELSE 'build' END) FROM tickets t WHERE t.id = workers.ticket);
  UPDATE tickets SET role = NULL WHERE stage IS NOT NULL;
  CREATE INDEX tickets_stage ON tickets (stage) WHERE stage IS NOT NULL;
  `,
  // 52: the usage ledger's rows carry the stage and workflow their run ran as (src/usage/ledger.ts), so spend reads by
  // stage and by workflow. Rows already written take their run's stage, or a gate reviewer's from its role.
  `
  ALTER TABLE requests ADD COLUMN stage TEXT;
  ALTER TABLE requests ADD COLUMN workflow TEXT;
  ALTER TABLE tool_runs ADD COLUMN stage TEXT;
  ALTER TABLE tool_runs ADD COLUMN workflow TEXT;
  ALTER TABLE run_context ADD COLUMN stage TEXT;
  ALTER TABLE run_context ADD COLUMN workflow TEXT;
  UPDATE requests SET stage = CASE
      WHEN kind = 'gate' AND role = 'verifier' THEN 'gate-verify'
      WHEN kind = 'gate' THEN 'gate-review'
      ELSE (SELECT w.stage FROM workers w WHERE w.ticket = requests.ticket AND w.epoch = requests.epoch)
    END
   WHERE ticket IS NOT NULL;
  UPDATE tool_runs SET stage = CASE
      WHEN kind = 'gate' AND role = 'verifier' THEN 'gate-verify'
      WHEN kind = 'gate' THEN 'gate-review'
      ELSE (SELECT w.stage FROM workers w WHERE w.ticket = tool_runs.ticket AND w.epoch = tool_runs.epoch)
    END
   WHERE ticket IS NOT NULL;
  CREATE INDEX requests_stage ON requests (stage, at) WHERE stage IS NOT NULL;
  `,
  // Lookups by kind (the latest limit_lifted, every pr_round) and a ticket's PRs. A prs row carries its status JSON,
  // so a scan of prs reads the whole table.
  `
  CREATE INDEX events_kind ON events (kind, seq);
  CREATE INDEX prs_ticket ON prs (ticket);
  `,
  // 54: a PR's round guidance (src/prs/guidance.ts): what the lead or the person wrote for its rounds, kept apart from
  // Radar's reads until a model's round uses it (ended 'used') or an edit of the brief takes it out ('withdrawn').
  `
  CREATE TABLE round_guidance (
    id        INTEGER PRIMARY KEY,
    pr        TEXT NOT NULL,
    text      TEXT NOT NULL,
    by        TEXT NOT NULL,
    at        INTEGER NOT NULL,
    scope     INTEGER NOT NULL DEFAULT 1,
    ended_at  INTEGER,
    ended_how TEXT,
    ended_by  TEXT
  );
  CREATE INDEX round_guidance_pr ON round_guidance (pr, ended_at);
  `,
];

const hashes = new Map<string, number>();
/** A hash of every migration's text: when it changes, openDb compares the database with a fresh build. */
export const schemaHash = () => {
  const text = allMigrations().join("\0");
  let h = hashes.get(text);
  if (h === undefined) hashes.set(text, (h = createHash("sha256").update(text).digest().readInt32BE(0)));
  return h;
};

type Col = { tbl: string; name: string; type: string; notnull: number; dflt_value: string | null };
const columns = (db: Db) =>
  db
    .prepare(
      "SELECT m.name AS tbl, p.name, p.type, p.\"notnull\", p.dflt_value FROM sqlite_master m, pragma_table_info(m.name) p WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%'",
    )
    .all() as Col[];

export type Drift = { table: string; column?: string; index?: string; fixable: boolean };

/** What a fresh build of every migration has that this database lacks: tables, columns and indexes. */
export function schemaDrift(db: Db): Drift[] {
  const fresh = new DatabaseSync(":memory:");
  try {
    for (const m of allMigrations()) fresh.exec(m);
    const have = new Set(columns(db).map((c) => `${c.tbl}.${c.name}`));
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name),
    );
    const indexes = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[]).map((t) => t.name),
    );
    const out: Drift[] = [];
    for (const t of fresh.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as {
      name: string;
    }[])
      if (!tables.has(t.name)) out.push({ table: t.name, fixable: true });
    for (const c of columns(fresh))
      if (tables.has(c.tbl) && !have.has(`${c.tbl}.${c.name}`))
        out.push({ table: c.tbl, column: c.name, fixable: !c.notnull || c.dflt_value !== null });
    for (const i of fresh.prepare("SELECT name, tbl_name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL").all() as {
      name: string;
      tbl_name: string;
    }[])
      if (!indexes.has(i.name)) out.push({ table: i.tbl_name, index: i.name, fixable: true });
    return out;
  } finally {
    fresh.close();
  }
}

/** Adds what schemaDrift finds missing, where SQLite can: whole tables and indexes, and columns that may be null or
 *  have a default. Never drops or changes anything. Returns what it couldn't add. */
export function repairSchema(db: Db): Drift[] {
  const drift = schemaDrift(db);
  if (!drift.length) return [];
  const fresh = new DatabaseSync(":memory:");
  try {
    for (const m of allMigrations()) fresh.exec(m);
    const sql = (type: string, name: string) =>
      (fresh.prepare("SELECT sql FROM sqlite_master WHERE type = ? AND name = ?").get(type, name) as { sql: string }).sql;
    const col = new Map(columns(fresh).map((c) => [`${c.tbl}.${c.name}`, c]));
    const left: Drift[] = [];
    for (const d of drift.filter((x) => !x.column && !x.index)) db.exec(sql("table", d.table));
    for (const d of drift.filter((x) => x.column)) {
      const c = col.get(`${d.table}.${d.column}`) as Col;
      if (!d.fixable) {
        left.push(d);
        continue;
      }
      db.exec(
        `ALTER TABLE "${d.table}" ADD COLUMN "${c.name}" ${c.type}${c.notnull ? " NOT NULL" : ""}${c.dflt_value !== null ? ` DEFAULT ${c.dflt_value}` : ""}`,
      );
    }
    for (const d of drift.filter((x) => x.index)) db.exec(sql("index", d.index as string));
    return left;
  } finally {
    fresh.close();
  }
}
