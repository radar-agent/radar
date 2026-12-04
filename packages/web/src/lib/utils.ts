import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs));

// The browser has Temporal too (or not yet): plain epoch-ms arithmetic is all the UI needs.
export function ago(ms?: number | null): string {
  if (!ms) return "–";
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)}d`;
  return `${Math.round(s / (86400 * 30))}mo`;
}
/** `ago` as a phrase: "3h ago", or "just now" (never "just now ago"). */
export const agoText = (ms?: number | null): string => {
  const a = ago(ms);
  return a === "just now" || a === "–" ? a : `${a} ago`;
};
export const when = (ms?: number | null) =>
  ms ? new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "–";
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
