// A worker on another machine: the messages waiting for its run live on the hub, so the hook (`radar hook`, on every
// tool call) fetches them through the node. Its own small module, so the hook doesn't load the node's run loop.
import { randomBytes } from "node:crypto";

/** Messages for this run, fetched from the hub for the hook (2 seconds at most: a hook must never hang the agent). */
export async function hubMessages(): Promise<string | null> {
  if (!process.env.RADAR_NODE_URL || !process.env.RADAR_RUN_TOKEN) return null;
  try {
    const r = await fetch(`${process.env.RADAR_NODE_URL}/run/messages`, {
      method: "POST",
      body: "{}",
      signal: AbortSignal.timeout(2000),
      headers: {
        "content-type": "application/json",
        "x-radar-run": process.env.RADAR_RUN_TOKEN,
        "idempotency-key": randomBytes(12).toString("hex"),
      },
    });
    return r.ok ? (((await r.json()) as { text?: string | null }).text ?? null) : null;
  } catch {
    return null;
  }
}
