import { useEffect, useState } from "react";

export type ThemePref = "system" | "light" | "dark";

export function useTheme(): [ThemePref, (t: ThemePref) => void] {
  const [pref, setPref] = useState<ThemePref>(() => {
    try {
      const t = localStorage.getItem("radar-theme");
      return t === "light" || t === "dark" ? t : "system";
    } catch {
      return "system";
    }
  });
  useEffect(() => {
    if (pref === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = pref;
    try {
      pref === "system" ? localStorage.removeItem("radar-theme") : localStorage.setItem("radar-theme", pref);
    } catch {}
  }, [pref]);
  return [pref, setPref];
}
