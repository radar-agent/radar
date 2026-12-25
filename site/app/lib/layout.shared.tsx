import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import { appName, githubUrl, npmUrl } from "./shared";

/** npm's square mark, drawn like the GitHub icon the header puts beside it. */
const NpmIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M1.763 0C.786 0 0 .786 0 1.763v20.474C0 23.214.786 24 1.763 24h20.474c.977 0 1.763-.786 1.763-1.763V1.763C24 .786 23.214 0 22.237 0zM5.13 5.323l13.837.019-.009 13.836h-3.464l.01-10.382h-3.456L12.04 19.17H5.113z" />
  </svg>
);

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
      { type: "icon", label: "npm", text: "npm", icon: <NpmIcon />, url: npmUrl, external: true },
    ],
  };
}
