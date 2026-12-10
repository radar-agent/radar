// Messages a service would send, in the person's inbox until they approve them (src/services/outbox.ts).
import type { Item } from "../inbox/inbox.ts";
import type { Ctx } from "../resources/registry.ts";
import {
  approve as approveOutbox,
  dropFailed,
  drop as dropOutbox,
  recentOutbox,
  retryOutbox,
  sendBack as sendBackOutbox,
  waitingOutbox,
} from "./outbox.ts";

/** Messages a service would send, waiting for the person's OK , and approved ones that
 *  failed to send. */
export function outboxItems(c: Ctx): Item[] {
  const rows = [...waitingOutbox(c.db), ...recentOutbox(c.db, 50).filter((r) => r.status === "failed")];
  return rows.map((r): Item => {
    const failed = r.status === "failed";
    return {
      kind: "outbox",
      id: r.id,
      title: failed ? `Couldn't send ${r.target}` : `Send ${r.target}?`,
      detail: [
        ...(failed ? [`**It failed:** ${r.result ?? "unknown"}`, ""] : []),
        ...(r.context ? ["**What it answers**", "", r.context.replace(/^/gm, "> "), ""] : []),
        failed ? "**What you approved**" : "**What Radar would send**",
        "",
        r.text,
      ].join("\n"),
      markdown: true,
      since: r.created_at,
      by: r.asked_by,
      ticket: r.ticket,
      facts: [r.service],
      ...(r.why ? { why: r.why } : {}),
      ...(r.link ? { links: [{ label: `Open in ${r.service}`, url: r.link }] } : {}),
      actions: failed
        ? [
            { key: "a", label: "try again", run: (cc) => retryOutbox(cc, r.id) },
            { key: "x", label: "drop", run: (cc) => dropFailed(cc, r.id) },
          ]
        : [
            { key: "a", label: "send", run: (cc) => approveOutbox(cc, r.id) },
            { key: "x", label: "drop", run: (cc) => dropOutbox(cc, r.id) },
          ],
      ...(failed
        ? {}
        : {
            edit: {
              prompt: "Edit it, then send your version",
              text: r.text,
              run: (cc: Ctx, text: string) => approveOutbox(cc, r.id, text),
            },
          }),
      reply: {
        prompt: "Send it back to Radar with a note (it rewrites it and asks again)",
        run: (cc, text) => sendBackOutbox(cc, r.id, text),
      },
    };
  });
}
