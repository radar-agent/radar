// Live updates: the server sends `change` whenever Radar's event log moves, and `lead` when Radar's conversation grows;
// we refetch what's on screen. Insights
// (/api/insights) is a fold of the whole ledger, which only grows when a run ends, so it refetches at most every half
// minute however busy the log is.
import { useEffect, useState } from "react";
import { queryClient } from "./api";

const SLOW_MS = 30_000;
const slow = (key: unknown) => typeof key === "string" && key.startsWith("/api/insights");

export function useLive(): boolean {
  const [up, setUp] = useState(false);
  useEffect(() => {
    const es = new EventSource("/api/stream");
    let t: ReturnType<typeof setTimeout> | undefined;
    let slowT: ReturnType<typeof setTimeout> | undefined;
    let slowAt = 0;
    const refreshSlow = () => {
      slowAt = Date.now();
      slowT = undefined;
      queryClient.invalidateQueries({ predicate: (q) => slow(q.queryKey[0]) });
    };
    es.addEventListener("hello", () => setUp(true));
    es.addEventListener("change", () => {
      clearTimeout(t);
      t = setTimeout(() => queryClient.invalidateQueries({ predicate: (q) => !slow(q.queryKey[0]) }), 250);
      if (!slowT) slowT = setTimeout(refreshSlow, Math.max(250, SLOW_MS - (Date.now() - slowAt)));
    });
    // Radar's conversation grew (src/lead/chat.ts): the Radar panel reads it again.
    es.addEventListener("lead", () =>
      queryClient.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith("/api/lead") }),
    );
    es.onerror = () => setUp(false);
    es.onopen = () => setUp(true);
    return () => {
      clearTimeout(t);
      clearTimeout(slowT);
      es.close();
    };
  }, []);
  return up;
}
