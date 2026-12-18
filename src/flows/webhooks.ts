// A workflow's own webhook (docs/plans/workflow-language.md, "Events from outside"): a core/webhook trigger node has a
// URL on the conductor's webhook listener, /hooks/flow/<workflow>/<node>, and a secret in the vault that only the person
// sets. Each delivery signed with it goes into the inbox as an event of the type `webhook.<workflow>.<node>`, once by
// its id, and the node starts a run for it. A CloudEvents envelope (structured or binary) gives the event its id,
// source, type, subject and time; anything else is its data as it came.

import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Db } from "../data/db.ts";
import { event } from "../data/db.ts";
import { type HookRoute, newHookSecret, signed } from "../forge/hooks.ts";
import { hookBases } from "../forge/manage.ts";
import { isPerson } from "../lib/actor.ts";
import type { Home } from "../lib/home.ts";
import { nowMs, parseWhen } from "../lib/time.ts";
import { findNode } from "../lib/workflow-doc.ts";
import { getMeta, readSecret, setSecret } from "../secrets/vault.ts";
import * as inbox from "./data/wf-inbox.ts";
import { FlowError, listWorkflows, liveVersion } from "./store.ts";

export const WEBHOOK_TYPE = "core/webhook";
/** The most a delivery's body may be. */
const MAX_BODY = 1_000_000;
const TTL_MS = 7 * 86_400_000;

/** The event type a webhook node's deliveries have. */
export const webhookType = (workflow: string, node: string) => `webhook.${workflow}.${node}`;

/** The vault name of a webhook node's secret. */
export function secretName(workflow: string, node: string): string {
  const plain = `FLOW_HOOK_${workflow}_${node}`.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  return plain.length <= 64
    ? plain
    : `FLOW_HOOK_${createHash("sha256").update(`${workflow}/${node}`).digest("hex").slice(0, 24).toUpperCase()}`;
}

const isWebhook = (type: string | undefined) => typeof type === "string" && type.split("@")[0] === WEBHOOK_TYPE;

/** Whether `node` is a core/webhook node in the live version of `workflow`. */
function liveWebhook(db: Db, workflow: string, node: string): boolean {
  const live = liveVersion(db, workflow);
  const hit = live ? findNode(live.doc, node) : null;
  return Boolean(hit && isWebhook(hit.node.type) && !hit.scope);
}

/** Sets a new secret for a webhook node (the old one stops working), and says where to send. The person's alone. */
export function setWebhook(
  c: { db: Db; home: Home; actor: string; cfg: { hookPort: number } },
  workflow: string,
  node: string,
): { urls: string[]; secret: string; vaultName: string } {
  if (!isPerson(c.actor)) throw new FlowError("setting up a webhook takes a secret, so it's the person's (ask them to run it)");
  if (!liveWebhook(c.db, workflow, node))
    throw new FlowError(`${workflow}'s live version has no ${WEBHOOK_TYPE} node ${node} (radar flow show ${workflow})`);
  if (!c.cfg.hookPort) throw new FlowError("hookPort is 0 (webhooks off): radar patch config config --hookPort 7422");
  const vaultName = secretName(workflow, node);
  const secret = newHookSecret();
  setSecret(c, c.actor, vaultName, secret);
  event(c.db, c.actor, "flow_webhook_set", null, { flow: workflow, node });
  return { urls: hookBases(c.cfg.hookPort).map((u) => `${u}/hooks/flow/${workflow}/${node}`), secret, vaultName };
}

type Headers = IncomingMessage["headers"];
const header = (h: Headers, name: string): string | undefined => {
  const v = h[name];
  return Array.isArray(v) ? v[0] : v;
};

/** A delivery as an event: from a CloudEvents envelope when it is one, else its body as data. */
export function envelopeOf(
  headers: Headers,
  body: Buffer,
): { id: string; source: string | null; type: string | null; subject: string; time: number | null; data: unknown } {
  const text = body.toString("utf8");
  let json: unknown = text;
  try {
    json = text.trim() ? JSON.parse(text) : null;
  } catch {}
  const type = String(header(headers, "content-type") ?? "");
  const digest = createHash("sha256").update(body).digest("hex").slice(0, 32);
  // A CloudEvents time is an RFC 3339 instant; one that isn't is left out, and the event takes the time it came.
  const timeOf = (t: unknown): number | null => {
    if (typeof t !== "string" || !/(Z|[+-]\d{2}:?\d{2})$/i.test(t.trim())) return null;
    try {
      return parseWhen(t);
    } catch {
      return null;
    }
  };
  if (type.startsWith("application/cloudevents+json") && json && typeof json === "object") {
    const e = json as Record<string, unknown>;
    return {
      id: String(e.id ?? digest),
      source: e.source ? String(e.source) : null,
      type: e.type ? String(e.type) : null,
      subject: String(e.subject ?? ""),
      time: timeOf(e.time),
      data: e.data ?? null,
    };
  }
  const ce = header(headers, "ce-id");
  return {
    id: String(
      ce ?? header(headers, "x-github-delivery") ?? header(headers, "x-gitea-delivery") ?? header(headers, "x-request-id") ?? digest,
    ),
    source: header(headers, "ce-source") ?? null,
    type: header(headers, "ce-type") ?? null,
    subject: String(header(headers, "ce-subject") ?? ""),
    time: timeOf(header(headers, "ce-time")),
    data: json,
  };
}

export const FLOW_HOOK_ROUTE: HookRoute = {
  path: /flow\/([a-z][a-z0-9-]*)\/([a-z][a-z0-9-]*)/,
  wanted: (c) =>
    listWorkflows(c.db).some(
      (w) =>
        w.live &&
        Object.entries(w.live.doc.nodes).some(([id, n]) => isWebhook(n.type) && getMeta(c.db, secretName(w.name, id)) !== undefined),
    ),
  handle(c, d) {
    const [workflow, node] = d.params as [string, string];
    if (!liveWebhook(c.db, workflow, node)) return 404;
    const secret = readSecret(c, secretName(workflow, node)).value;
    if (!secret || !signed(d.headers, d.body, secret)) {
      c.log.warn("flows.webhook_refused", `a webhook for ${workflow}/${node} without a valid signature (from ${d.from})`);
      return 401;
    }
    if (d.body.length > MAX_BODY) return 413;
    const e = envelopeOf(d.headers, d.body);
    const now = nowMs();
    const fresh = inbox.insert(c.db, {
      source: `webhook:${workflow}/${node}${e.source ? `:${e.source}` : ""}`,
      id: e.id,
      type: webhookType(workflow, node),
      subject: e.subject || (e.type ?? ""),
      time: e.time ?? now,
      data: (e.data && typeof e.data === "object" && !Array.isArray(e.data) ? e.data : { body: e.data }) as Record<string, unknown>,
      expires_at: now + TTL_MS,
    });
    // What came is kept in the inbox, which forgets it; the log says only that it came.
    event(c.db, `webhook:${workflow}`, "flow_webhook", null, { flow: workflow, node, id: e.id, bytes: d.body.length, fresh });
    return fresh ? 202 : 200;
  },
};
