// A message or conversation that came in through a service (Slack, Intercom) as a typed event, `service.inbound`, for a
// workflow to start on or wait for. Its text is someone else's words, so it's sensitive: a run that reads it forgets
// it after its retention.

import { Type } from "typebox";
import * as sources from "../data/tables/sources.ts";
import { getSource, sourceText } from "../memory/sources.ts";
import type { EventType } from "../nodes/events.ts";

const S = (description: string) => Type.String({ description });
const KINDS = new Set(["message", "conversation"]);
const MAX_TEXT = 20_000;

export const INBOUND_EVENT: EventType = {
  type: "service.inbound",
  about: "a message or a customer's conversation came in through a service (Slack, Intercom)",
  from: ["source_added"],
  sensitive: true,
  data: Type.Object({
    service: S("the service: slack, intercom"),
    kind: S("message or conversation"),
    key: S("its id in the service"),
    from: S("who wrote it, by their id in the service"),
    fromName: S("their name, as the service gives it"),
    person: Type.Boolean({ description: "it was the person Radar works for" }),
    where: S("where it was said: a channel, a conversation"),
    link: S("a link to it, or empty"),
    text: S("what was said (for a conversation, its latest messages)"),
    toRadar: Type.Boolean({ description: "it was said to Radar (a DM, a mention), so the lead heard it at once" }),
    private: Type.Boolean({ description: "a customer's words, triaged only where they aren't trained on" }),
    source: S("the source it's kept as: radar source show <id>"),
    meta: Type.Record(Type.String(), Type.Unknown(), { description: "what the service adds: a conversation's id and state" }),
  }),
  map(db, e) {
    const row = sources.get(db, String(e.payload.source ?? ""));
    if (!row || !KINDS.has(row.kind) || typeof row.meta.service !== "string") return null;
    const s = getSource(db, row.id);
    const m = row.meta;
    const { service, key, from, fromName, person, where, toRadar, private: priv, reply: _reply, at: _at, ...rest } = m;
    return {
      subject: `${String(service)}:${String(key ?? row.id)}`,
      data: {
        service: String(service),
        kind: row.kind,
        key: String(key ?? ""),
        from: String(from ?? ""),
        fromName: String(fromName ?? ""),
        person: person === true,
        where: String(where ?? ""),
        link: row.url ?? "",
        text: (s ? (sourceText(s) ?? "") : "").slice(0, MAX_TEXT),
        toRadar: toRadar === true,
        private: priv === true,
        source: row.id,
        meta: rest,
      },
    };
  },
};
