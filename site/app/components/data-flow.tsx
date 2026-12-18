// <DataFlow />: a map of where data goes. Your machine in the middle (the database, the event log, the usage ledger,
// the vault), and each thing that can reach outside it, which the reader switches on and off to see what leaves,
// what's masked first and what waits for their OK. The words are FLOWS (app/lib/explainers.ts), checked against
// src/services/, src/harness/ and the security page.
import { asMarkdown } from "fumadocs-core/server";
import { type KeyboardEvent, useId, useState } from "react";
import { cn } from "@/lib/cn";
import { dataFlowMarkdown, FLOWS, type Flow, INSTALLS_NOTE, MACHINE, NO_TELEMETRY, PUBLIC_DATA_NOTE } from "@/lib/explainers";
import { Frame, Label } from "./explainer-ui";

type Services = { slack: boolean; intercom: boolean; google: boolean; linear: boolean };
type NodeId = "machine" | "telemetry" | "model" | "git" | keyof Services;

const W = 800;
const H = 430;
const M = { x: 270, y: 104, w: 260, h: 266 };

type Tone = "wait" | "mask" | "plain";
type Box = { x: number; y: number; w: number; h: number; sub: string; badges: [string, Tone][] };
const NODES: Record<"model" | "git" | keyof Services, Box & { side: "left" | "right"; dock: number }> = {
  model: {
    x: 20,
    y: 112,
    w: 180,
    h: 74,
    sub: "Anthropic, OpenAI, OpenRouter…",
    side: "left",
    dock: 170,
    badges: [["your code, briefs", "plain"]],
  },
  git: { x: 20, y: 276, w: 180, h: 74, sub: "GitHub, Forgejo, Gitea", side: "left", dock: 312, badges: [["pushed after review", "plain"]] },
  slack: { x: 600, y: 18, w: 180, h: 74, sub: "Radar's own app", side: "right", dock: 150, badges: [["waits for OK", "wait"]] },
  intercom: {
    x: 600,
    y: 118,
    w: 180,
    h: 74,
    sub: "customers' messages",
    side: "right",
    dock: 205,
    badges: [
      ["masked first", "mask"],
      ["waits for OK", "wait"],
    ],
  },
  google: { x: 600, y: 218, w: 180, h: 74, sub: "Drive, Docs, Calendar", side: "right", dock: 262, badges: [["sharing waits", "wait"]] },
  linear: {
    x: 600,
    y: 318,
    w: 180,
    h: 74,
    sub: "through its MCP server",
    side: "right",
    dock: 320,
    badges: [["changes recorded", "plain"]],
  },
};

const NAMES: Record<NodeId, string> = {
  machine: MACHINE.name,
  telemetry: "Telemetry",
  model: "Model provider",
  git: "Git host",
  slack: "Slack",
  intercom: "Intercom",
  google: "Google",
  linear: "Linear",
};

function DataFlowView() {
  const [local, setLocal] = useState(false);
  const [git, setGit] = useState(true);
  const [svc, setSvc] = useState<Services>({ slack: false, intercom: false, google: false, linear: false });
  const [sel, setSel] = useState<NodeId>("machine");
  const id = useId();

  const on: Record<NodeId, boolean> = { machine: true, telemetry: false, model: !local, git, ...svc };
  const leaving = [
    !local && "each agent's requests to its model provider",
    git && "branches and pull requests to your git host",
    svc.slack && "Slack messages (others' only after your OK)",
    svc.intercom && "Intercom notes and replies (replies only after your OK)",
    svc.google && "Google edits (sharing only after your OK)",
    svc.linear && "Linear changes",
  ].filter(Boolean) as string[];

  const flip = (k: keyof Services) => {
    setSvc((s) => ({ ...s, [k]: !s[k] }));
    setSel(k);
  };

  return (
    <Frame label="Where your data goes">
      <div className="flex flex-col gap-4 border-b border-fd-border p-4 sm:flex-row sm:flex-wrap sm:items-start sm:gap-x-8">
        <fieldset>
          <legend className="mb-1.5 text-xs text-fd-muted-foreground">Models</legend>
          <div className="flex rounded-md border border-fd-border p-0.5">
            {[
              [false, "A cloud model"],
              [true, "Local models only"],
            ].map(([v, t]) => (
              <label
                key={String(v)}
                className={cn(
                  "cursor-pointer rounded px-2.5 py-1 text-sm transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-fd-ring",
                  local === v ? "bg-fd-primary/15 text-fd-foreground" : "text-fd-muted-foreground hover:text-fd-foreground",
                )}
              >
                <input
                  type="radio"
                  name={`${id}-models`}
                  className="sr-only"
                  checked={local === v}
                  onChange={() => {
                    setLocal(v as boolean);
                    setSel(v ? "machine" : "model");
                  }}
                />
                {t as string}
              </label>
            ))}
          </div>
        </fieldset>
        <div>
          <div className="mb-1.5 text-xs text-fd-muted-foreground">Your code</div>
          <Switch
            label="Push to a git host"
            on={git}
            onChange={() => {
              setGit(!git);
              setSel("git");
            }}
          />
        </div>
        <div>
          <div className="mb-1.5 text-xs text-fd-muted-foreground">Services you connect</div>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {(["slack", "intercom", "google", "linear"] as const).map((k) => (
              <Switch key={k} label={NAMES[k]} on={svc[k]} onChange={() => flip(k)} />
            ))}
          </div>
        </div>
      </div>

      <div className="@container px-2 pt-2">
        <NodeList on={on} sel={sel} onPick={setSel} />
        <svg viewBox={`0 0 ${W} ${H}`} className="mx-auto hidden w-full max-w-[820px] @lg:block" aria-label="A map of where data goes">
          <title>A map of where data goes</title>
          <style>{`@keyframes radar-flow{to{stroke-dashoffset:-18}}.radar-flow{animation:radar-flow 1.1s linear infinite}@media (prefers-reduced-motion: reduce){.radar-flow{animation:none}}`}</style>

          {/* Telemetry: there is none. */}
          <line x1={400} y1={60} x2={400} y2={M.y} className="stroke-fd-border" strokeWidth="1.5" strokeDasharray="3 5" />
          <g transform="translate(400 82)">
            <circle r="9" className="fill-fd-card stroke-rose-500/70" strokeWidth="1.5" />
            <path d="M-3.5 -3.5 L3.5 3.5 M3.5 -3.5 L-3.5 3.5" className="stroke-rose-500" strokeWidth="1.6" strokeLinecap="round" />
          </g>
          <NodeBox
            id="telemetry"
            x={310}
            y={12}
            w={180}
            h={48}
            title="Radar's own servers"
            sub="none: no telemetry"
            sel={sel}
            on
            onPick={setSel}
            dim
          />

          {/* Edges, under the boxes. */}
          {(Object.keys(NODES) as (keyof typeof NODES)[]).map((k) => {
            const n = NODES[k];
            const x1 = n.side === "left" ? M.x : M.x + M.w;
            const x2 = n.side === "left" ? n.x + n.w : n.x;
            const y2 = n.y + n.h / 2;
            const dx = (x2 - x1) / 2;
            const d = `M${x1} ${n.dock} C${x1 + dx} ${n.dock}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
            const live = on[k];
            return (
              <g key={k}>
                <path
                  d={d}
                  fill="none"
                  strokeWidth={live ? 2 : 1.25}
                  strokeDasharray={live ? "6 12" : "2 6"}
                  className={cn(live ? "radar-flow stroke-fd-primary" : "stroke-fd-border")}
                />
              </g>
            );
          })}

          {/* Your machine. */}
          {/* biome-ignore lint/a11y/useSemanticElements: an SVG shape can't be a <button>; it takes the role, focus and keys */}
          <g
            role="button"
            tabIndex={0}
            aria-label={`${MACHINE.name}: show details`}
            aria-pressed={sel === "machine"}
            onClick={() => setSel("machine")}
            onKeyDown={keyPick(() => setSel("machine"))}
            className="cursor-pointer outline-none [&:focus-visible>rect:first-child]:stroke-fd-ring"
          >
            <rect
              x={M.x}
              y={M.y}
              width={M.w}
              height={M.h}
              rx="14"
              className={cn("fill-fd-background", sel === "machine" ? "stroke-fd-primary" : "stroke-fd-border")}
              strokeWidth={sel === "machine" ? 2 : 1.5}
            />
            <text x={M.x + 16} y={M.y + 26} className="fill-fd-foreground font-heading text-[15px] font-semibold">
              {MACHINE.name}
            </text>
            <text
              x={M.x + M.w - 16}
              y={M.y + 26}
              textAnchor="end"
              className="fill-fd-muted-foreground font-mono text-[9px] tracking-widest"
            >
              ~/.radar
            </text>
            {MACHINE.parts.map((p, i) => (
              <g key={p.name} transform={`translate(${M.x + 14} ${M.y + 42 + i * 38})`}>
                <rect width={M.w - 28} height="32" rx="7" className="fill-fd-card stroke-fd-border" />
                <text x="10" y="14" className="fill-fd-foreground text-[11.5px] font-medium">
                  {p.name}
                </text>
                <text x="10" y="26" className="fill-fd-muted-foreground text-[9.5px]">
                  {SHORT[p.name] ?? p.where}
                </text>
              </g>
            ))}
            <g transform={`translate(${M.x + 14} ${M.y + 42 + 4 * 38 + 6})`}>
              <rect
                width={M.w - 28}
                height="32"
                rx="7"
                className={cn(local ? "fill-fd-primary/10 stroke-fd-primary" : "fill-transparent stroke-fd-border")}
                strokeDasharray={local ? undefined : "3 4"}
              />
              <text x="10" y="14" className={cn("text-[11.5px] font-medium", local ? "fill-fd-foreground" : "fill-fd-muted-foreground")}>
                Local model
              </text>
              <text x="10" y="26" className="fill-fd-muted-foreground text-[9.5px]">
                {local ? "Ollama, LM Studio, llama.cpp, vLLM: nothing leaves" : "off: switch on Local models only"}
              </text>
            </g>
          </g>

          {(Object.keys(NODES) as (keyof typeof NODES)[]).map((k) => {
            const n = NODES[k];
            return (
              <NodeBox
                key={k}
                id={k}
                x={n.x}
                y={n.y}
                w={n.w}
                h={n.h}
                title={NAMES[k]}
                sub={on[k] ? n.sub : k === "model" ? "not used" : "not connected"}
                sel={sel}
                on={on[k]}
                badges={on[k] ? n.badges : []}
                onPick={setSel}
              />
            );
          })}
        </svg>
      </div>

      <div className="grid gap-4 border-t border-fd-border p-4 md:grid-cols-[1fr_1.3fr] md:p-5">
        <div aria-live="polite">
          <Label>Leaving your machine now</Label>
          {leaving.length ? (
            <ul className="flex flex-col gap-1 text-sm text-fd-foreground">
              {leaving.map((t) => (
                <li key={t} className="flex gap-2">
                  <span className="mt-2 size-1.5 shrink-0 rounded-full bg-fd-primary" />
                  {t}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm font-medium text-fd-primary">Nothing. Every model runs on a server you run, and no work is pushed.</p>
          )}
          <p className="mt-3 text-xs leading-relaxed text-fd-muted-foreground">
            {NO_TELEMETRY} {PUBLIC_DATA_NOTE} {INSTALLS_NOTE}
          </p>
        </div>
        <Details id={sel} local={local} on={on[sel]} />
      </div>
    </Frame>
  );
}

/** On a narrow screen, the map as a list: the same places, what each is and whether it's on. */
function NodeList({ on, sel, onPick }: { on: Record<NodeId, boolean>; sel: NodeId; onPick: (id: NodeId) => void }) {
  const ids: NodeId[] = ["machine", "model", "git", "slack", "intercom", "google", "linear", "telemetry"];
  return (
    <ul className="grid grid-cols-2 gap-1.5 px-2 pb-2 @lg:hidden">
      {ids.map((k) => {
        const n = k in NODES ? NODES[k as keyof typeof NODES] : null;
        const live = k === "machine" || on[k];
        return (
          <li key={k}>
            <button
              type="button"
              aria-pressed={sel === k}
              onClick={() => onPick(k)}
              className={cn(
                "flex h-full w-full flex-col items-start gap-1 rounded-lg border p-2 text-left focus-visible:outline-2 focus-visible:outline-fd-ring",
                sel === k ? "border-fd-primary" : live ? "border-fd-primary/40" : "border-dashed border-fd-border",
              )}
            >
              <span className={cn("text-sm font-semibold", live ? "text-fd-foreground" : "text-fd-muted-foreground")}>{NAMES[k]}</span>
              <span className="text-[0.7rem] text-fd-muted-foreground">
                {k === "machine"
                  ? "everything stays here"
                  : k === "telemetry"
                    ? "none"
                    : live
                      ? n?.sub
                      : k === "model"
                        ? "not used"
                        : "not connected"}
              </span>
              {live && n?.badges.length ? (
                <span className="flex flex-wrap gap-1">
                  {n.badges.map(([t, tone]) => (
                    <span
                      key={t}
                      className={cn(
                        "rounded-full border px-1.5 font-mono text-[0.6rem]",
                        tone === "wait"
                          ? "border-amber-500/60 text-amber-700 dark:text-amber-300"
                          : "border-fd-border text-fd-muted-foreground",
                      )}
                    >
                      {t}
                    </span>
                  ))}
                </span>
              ) : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

const SHORT: Record<string, string> = {
  Database: "~/.radar/radar.db: tasks, memory, rules, settings",
  "Event log": "every step, in order, and who took it",
  "Usage ledger": "every model request and tool call, as numbers",
  Vault: "your keys, in the keychain; agents never see them",
};

const keyPick = (fn: () => void) => (e: KeyboardEvent) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    fn();
  }
};

function NodeBox(p: {
  id: NodeId;
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  sub: string;
  sel: NodeId;
  on: boolean;
  dim?: boolean;
  badges?: [string, Tone][];
  onPick: (id: NodeId) => void;
}) {
  const picked = p.sel === p.id;
  const top = p.badges?.length ? p.y + 22 : p.y + p.h / 2 - 3;
  let bx = p.x + 10;
  return (
    // biome-ignore lint/a11y/useSemanticElements: an SVG shape can't be a <button>; it takes the role, focus and keys
    <g
      role="button"
      tabIndex={0}
      aria-label={`${p.title}: ${p.sub}. Show details`}
      aria-pressed={picked}
      onClick={() => p.onPick(p.id)}
      onKeyDown={keyPick(() => p.onPick(p.id))}
      className="cursor-pointer outline-none [&:focus-visible>rect]:stroke-fd-ring"
    >
      <rect
        x={p.x}
        y={p.y}
        width={p.w}
        height={p.h}
        rx="10"
        className={cn(
          "transition-colors",
          p.on && !p.dim ? "fill-fd-card" : "fill-fd-background",
          picked ? "stroke-fd-primary" : p.on && !p.dim ? "stroke-fd-primary/50" : "stroke-fd-border",
        )}
        strokeWidth={picked ? 2 : 1.25}
        strokeDasharray={p.on || p.dim ? undefined : "4 4"}
      />
      <text
        x={p.x + 12}
        y={top}
        className={cn("text-[12.5px] font-semibold", p.on && !p.dim ? "fill-fd-foreground" : "fill-fd-muted-foreground")}
      >
        {p.title}
      </text>
      <text x={p.x + 12} y={top + 15} className="fill-fd-muted-foreground text-[10px]">
        {p.sub}
      </text>
      {p.badges?.map(([t, tone]) => {
        const x = bx;
        bx += badgeWidth(t) + 4;
        return <Badge key={t} x={x} y={p.y + p.h - 24} text={t} tone={tone} />;
      })}
    </g>
  );
}

const badgeWidth = (text: string) => text.length * 5.3 + 12;

function Badge({ x, y, text, tone }: { x: number; y: number; text: string; tone: Tone }) {
  const w = badgeWidth(text);
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect
        width={w}
        height="16"
        rx="8"
        className={cn(
          tone === "wait" && "fill-amber-100 stroke-amber-500/70 dark:fill-amber-950",
          tone === "mask" && "fill-fd-accent stroke-fd-primary/60",
          tone === "plain" && "fill-fd-card stroke-fd-border",
        )}
      />
      <text
        x={w / 2}
        y="11.5"
        textAnchor="middle"
        className={cn(
          "font-mono text-[9px]",
          tone === "wait"
            ? "fill-amber-800 dark:fill-amber-200"
            : tone === "mask"
              ? "fill-fd-accent-foreground"
              : "fill-fd-muted-foreground",
        )}
      >
        {text}
      </text>
    </g>
  );
}

function Switch({ label, on, onChange }: { label: string; on: boolean; onChange: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={onChange}
      className="group inline-flex items-center gap-2 rounded-md text-sm text-fd-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fd-ring"
    >
      <span
        className={cn(
          "relative h-5 w-9 rounded-full border transition-colors",
          on ? "border-fd-primary bg-fd-primary" : "border-fd-border bg-fd-muted",
        )}
      >
        <span
          className={cn(
            "absolute top-0.5 size-3.5 rounded-full shadow transition-all motion-reduce:transition-none",
            on ? "left-[1.1rem] bg-fd-primary-foreground" : "left-0.5 bg-fd-muted-foreground",
          )}
        />
      </span>
      {label}
    </button>
  );
}

function Details({ id, local, on }: { id: NodeId; local: boolean; on: boolean }) {
  if (id === "machine")
    return (
      <div>
        <Label>{MACHINE.name}: what stays here</Label>
        <dl className="grid gap-2 text-sm">
          {MACHINE.parts.map((p) => (
            <div key={p.name}>
              <dt className="font-medium text-fd-foreground">
                {p.name} <span className="font-normal text-fd-muted-foreground">({p.where})</span>
              </dt>
              <dd className="text-fd-muted-foreground">{p.what}</dd>
            </div>
          ))}
        </dl>
      </div>
    );
  if (id === "telemetry")
    return (
      <div>
        <Label>Telemetry</Label>
        <p className="text-sm text-fd-foreground">{NO_TELEMETRY}</p>
      </div>
    );
  const f = (id === "model" ? (local ? FLOWS.local : FLOWS.cloud) : FLOWS[id]) as Flow;
  return (
    <div>
      <Label>
        {f.name}: {f.what}
      </Label>
      {!on ? (
        <p className="mb-2 text-sm text-fd-muted-foreground">
          {id === "model"
            ? "Not used: every agent runs on a local model."
            : id === "git"
              ? "Off: work lands on a local branch, and nothing is pushed."
              : "Not connected. Switched on, this is what it does:"}
        </p>
      ) : null}
      {id === "model" && local ? (
        <p className="text-sm text-fd-foreground">{FLOWS.local?.out[0]}</p>
      ) : (
        <div className={cn("grid gap-3 sm:grid-cols-2", !on && "opacity-60")}>
          {f.in?.length ? <Part title="Comes in" items={f.in} /> : null}
          <Part title="Goes out" items={f.out} />
          {f.masked?.length ? <Part title="Masked first" items={f.masked} tone="mask" /> : null}
          {f.waits?.length ? <Part title="Waits for your OK" items={f.waits} tone="wait" /> : null}
        </div>
      )}
    </div>
  );
}

function Part({ title, items, tone }: { title: string; items: string[]; tone?: "wait" | "mask" }) {
  return (
    <div
      className={cn(
        "rounded-md border p-2.5",
        tone === "wait"
          ? "border-amber-500/40 bg-amber-500/5"
          : tone === "mask"
            ? "border-fd-primary/40 bg-fd-accent/60"
            : "border-fd-border",
      )}
    >
      <div
        className={cn(
          "plot-label mb-1",
          tone === "wait"
            ? "text-amber-700 dark:text-amber-300"
            : tone === "mask"
              ? "text-fd-accent-foreground"
              : "text-fd-muted-foreground",
        )}
      >
        {title}
      </div>
      <ul className="flex flex-col gap-1 text-sm text-fd-foreground">
        {items.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
    </div>
  );
}

/** In the page's Markdown for agents (asMarkdown), where data goes, as a list. */
export function DataFlow() {
  return asMarkdown() ? `\n${dataFlowMarkdown()}\n\n` : <DataFlowView />;
}
