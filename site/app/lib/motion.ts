import { type RefObject, useEffect, useRef, useState } from "react";

/** Whether the reader asked for less motion. False on the server and until the page hydrates. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const m = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(m.matches);
    const on = () => setReduced(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return reduced;
}

/** Whether the element is on screen, so an animation runs only while someone can see it. */
export function useInView(ref: RefObject<Element | null>, threshold = 0.35): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setSeen(Boolean(e?.isIntersecting)), { threshold });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, threshold]);
  return seen;
}

/** Calls `tick` every `ms` while `on`. */
export function useTicker(on: boolean, ms: number, tick: () => void): void {
  const fn = useRef(tick);
  fn.current = tick;
  useEffect(() => {
    if (!on) return;
    const id = window.setInterval(() => fn.current(), ms);
    return () => window.clearInterval(id);
  }, [on, ms]);
}
