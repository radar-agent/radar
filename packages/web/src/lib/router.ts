// Hash routes (#/ticket/rd-1?tab=x): the server only ever serves one page, and links survive a restart.
import { useSyncExternalStore } from "react";

const subscribe = (cb: () => void) => {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
};
const snapshot = () => window.location.hash;

export type Route = { path: string; parts: string[]; params: URLSearchParams };

export function parse(hash: string): Route {
  const [path = "/", query = ""] = hash.replace(/^#/, "").split("?");
  return { path: path || "/", parts: path.split("/").filter(Boolean).map(decodeURIComponent), params: new URLSearchParams(query) };
}
export const useRoute = (): Route => parse(useSyncExternalStore(subscribe, snapshot));
export const navigate = (to: string) => {
  window.location.hash = to.startsWith("#") ? to : `#${to}`;
};
export const href = (...parts: (string | number)[]) => `#/${parts.map((p) => encodeURIComponent(String(p))).join("/")}`;

/** Where a search hit or a record reference lives in the UI. */
export function refHref(ref: string): string {
  const [kind = "", ...rest] = ref.split(":");
  const id = rest.join(":");
  if (kind === "note") return href("note", id);
  if (kind === "belief") return href("note", id.split("#")[0] ?? id);
  if (kind === "ticket") return href("ticket", id);
  return href("r", kind, id);
}
export const recordHref = (res: string, id: string | number) =>
  res === "ticket" ? href("ticket", id) : res === "note" ? href("note", id) : href("r", res, id);
