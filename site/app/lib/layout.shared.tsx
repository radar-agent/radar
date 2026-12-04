import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import { appName, githubUrl } from "./shared";

/** The wordmark: the single scope (assets/radar-icon.svg) beside the name. */
export function Wordmark() {
  return (
    <span className="inline-flex items-center gap-2">
      <img src="/radar-icon.svg" alt="" width={24} height={24} className="rounded-[5px]" />
      <span className="font-heading text-[1.05rem] font-bold tracking-tight">{appName}</span>
    </span>
  );
}

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: <Wordmark />,
      url: "/",
    },
    githubUrl,
    links: [
      { text: "Docs", url: "/docs", active: "nested-url" },
      { text: "Changelog", url: "/docs/changelog" },
    ],
  };
}
