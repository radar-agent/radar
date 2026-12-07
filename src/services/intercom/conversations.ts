// Customers' conversations, polled: every conversation updated since the cursor in which a customer wrote something
// new goes to the inbound pipeline as a private item (its contact details masked), for the triage pass to read on a
// configuration that doesn't train on it. Replies from the team alone aren't news.
//
// The cursor is the newest `updated_at` read, and each conversation's newest message seen. The first poll starts from
// now: Radar doesn't read back through history.
import type { Source, SourceCtx } from "../service.ts";
import { type Conversation, convLink, intercom, intercomState, isCustomer, messages, transcript } from "./api.ts";

type Cursor = { since: number; seen: Record<string, number> };
/** The most conversations one poll reads. */
const MAX = 100;

export const intercomConversations: Source = {
  id: "conversations",
  doc: "customers' new messages in conversations, for triage",
  everyMs: 15 * 60_000,
  async poll(c: SourceCtx, cursor, now) {
    const cur: Cursor = cursor ? (JSON.parse(cursor) as Cursor) : { since: Math.floor(now / 1000), seen: {} };
    if (!cursor) return { cursor: JSON.stringify(cur), found: 0 };
    const st = intercomState(c.db);
    const found: Conversation[] = [];
    let after: string | undefined;
    do {
      const r = await intercom<{ conversations?: Conversation[]; pages?: { next?: { starting_after?: string } } }>(
        c,
        "/conversations/search",
        {
          body: {
            query: { field: "updated_at", operator: ">", value: cur.since },
            sort: { field: "updated_at", order: "ascending" },
            pagination: { per_page: 50, ...(after ? { starting_after: after } : {}) },
          },
        },
      );
      found.push(...(r.conversations ?? []));
      after = r.pages?.next?.starting_after;
    } while (after && found.length < MAX);

    let n = 0;
    for (const brief of found.slice(0, MAX)) {
      const conv = await intercom<Conversation>(c, `/conversations/${brief.id}?display_as=plaintext`);
      const all = messages(conv);
      const seen = cur.seen[conv.id] ?? cur.since;
      const fresh = all.filter((p) => p.created_at > seen && isCustomer(p.author) && p.part_type !== "note");
      const last = all.at(-1);
      if (last) cur.seen[conv.id] = Math.max(seen, last.created_at);
      cur.since = Math.max(cur.since, conv.updated_at);
      const latest = fresh.at(-1);
      if (!latest) continue;
      const customer = latest.author?.id ?? conv.contacts?.contacts?.[0]?.id ?? "unknown";
      const r = c.pipes.inbound({
        service: "intercom",
        key: `${conv.id}:${latest.id}`,
        kind: "conversation",
        private: true,
        from: { id: customer, name: `customer ${customer}`, person: false },
        where: `Intercom conversation ${conv.id}${conv.title ? ` (“${conv.title}”)` : ""}`,
        link: convLink(st.app, conv.id),
        text: transcript(conv, 20),
        at: latest.created_at * 1000,
        toRadar: false,
        reply: `radar intercom reply ${conv.id} --body <file|->`,
        meta: { conversation: conv.id, state: conv.state ?? null, new: fresh.length },
      });
      if (!r.duplicate) n++;
    }
    // Conversations not touched in 30 days are forgotten; the cursor's time still covers them.
    const old = cur.since - 30 * 86_400;
    cur.seen = Object.fromEntries(Object.entries(cur.seen).filter(([, t]) => t > old));
    return { cursor: JSON.stringify(cur), found: n };
  },
};
