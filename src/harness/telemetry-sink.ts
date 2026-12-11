// `radar telemetry-sink`: runs a harness's command with its OpenTelemetry pointed at a local port, and keeps what the
// adapter makes of each event (TelemetrySpec.otlp.record) in the session's telemetry file (telemetry.ts). The agent
// keeps the sink's terminal, stdin and stdout; the sink forwards the signals a caller stops it with and exits as the
// agent did. If the port can't be opened, the agent runs without telemetry: the sink never stands in a run's way.
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { nowMs } from "../lib/time.ts";
import type { OtlpEvent, TelemetrySpec } from "./harness.ts";
import { otlpEvents } from "./otlp.ts";
import { adapterOf } from "./registry.ts";
import { appendTelemetry, OTLP_PLACEHOLDER, pruneTelemetry, type TelemetryRecord, telemetryFile } from "./telemetry.ts";

/** A request body larger than this is refused (an export batch is kilobytes). */
const MAX_BODY = 16 * 1024 * 1024;
/** How long a stopped agent gets before the sink kills it outright, inside the 5 s its callers wait before killing
 *  the sink. */
const STOP_GRACE_MS = 4000;
/** After the agent exits, how long the sink waits for exports still arriving. */
const DRAIN_MS = 1500;

/** The records one export request makes, by the file they go in: `key` (a session Radar named) when given, else the
 *  session each event names. An event the adapter doesn't keep, or one with no session, is dropped. */
export function sinkRecords(
  name: string,
  otlp: NonNullable<TelemetrySpec["otlp"]>,
  body: unknown,
  o: { key?: string | null; env?: NodeJS.ProcessEnv } = {},
): Map<string, TelemetryRecord[]> {
  const out = new Map<string, TelemetryRecord[]>();
  for (const e of otlpEvents(body) as OtlpEvent[]) {
    let r: ReturnType<typeof otlp.record> = null;
    try {
      r = otlp.record(e);
    } catch {}
    const session = o.key || r?.session;
    if (!r || !session) continue;
    const file = telemetryFile(name, session, o.env);
    out.set(file, [...(out.get(file) ?? []), r.record]);
  }
  return out;
}

function listen(server: Server): Promise<number | null> {
  return new Promise((res) => {
    server.once("error", () => res(null));
    server.listen(0, "127.0.0.1", () => res((server.address() as AddressInfo).port));
  });
}

/** Runs `argv` under the sink for harness `name`; resolves with the exit code to leave with (a signal the agent died
 *  of is re-raised by the caller: `signal`). */
export async function runSink(o: {
  harness: string;
  key: string | null;
  argv: string[];
  env?: NodeJS.ProcessEnv;
}): Promise<{ code: number; signal: NodeJS.Signals | null }> {
  const env = o.env ?? process.env;
  const otlp = adapterOf(o.harness)?.telemetry.otlp;
  let inFlight = 0;
  const server = createServer((req, res) => {
    inFlight++;
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size <= MAX_BODY) chunks.push(c);
    });
    req.on("end", () => {
      try {
        if (otlp && size <= MAX_BODY && /\/v1\/logs\/?$/.test(req.url ?? "")) {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          for (const [file, recs] of sinkRecords(o.harness, otlp, body, { key: o.key, env })) appendTelemetry(file, recs);
        }
      } catch {}
      res.writeHead(size > MAX_BODY ? 413 : 200, { "content-type": "application/json" });
      res.end("{}");
      inFlight--;
    });
    req.on("error", () => inFlight--);
  });
  const port = otlp ? await listen(server) : null;
  const endpoint = port ? `http://127.0.0.1:${port}` : null;
  pruneTelemetry(env);
  // Without a port, a placeholder points at the discard port: the harness's exporter fails quietly.
  const argv = o.argv.map((a) => a.split(OTLP_PLACEHOLDER).join(endpoint ?? "http://127.0.0.1:9"));
  const childEnv = endpoint && otlp ? { ...env, ...otlp.env, OTEL_EXPORTER_OTLP_ENDPOINT: endpoint } : { ...env };
  const [bin, ...args] = argv;
  if (!bin) throw new Error("telemetry-sink: no command to run");
  const child = spawn(bin, args, { stdio: "inherit", env: childEnv });
  // Ctrl-C reaches the agent from the terminal itself: forwarding it too would make it two.
  const ignore = () => {};
  process.on("SIGINT", ignore);
  const forward = (sig: NodeJS.Signals) => () => {
    child.kill(sig);
    if (sig !== "SIGHUP") setTimeout(() => child.kill("SIGKILL"), STOP_GRACE_MS).unref();
  };
  const handlers = (["SIGTERM", "SIGHUP", "SIGQUIT"] as NodeJS.Signals[]).map((s) => [s, forward(s)] as const);
  for (const [s, h] of handlers) process.on(s, h);
  const exit = await new Promise<{ code: number; signal: NodeJS.Signals | null }>((res) => {
    child.on("error", (e) => {
      process.stderr.write(`${bin}: ${e.message}\n`);
      res({ code: 127, signal: null });
    });
    child.on("exit", (code, signal) => res({ code: code ?? 1, signal }));
  });
  const until = nowMs() + DRAIN_MS;
  while (inFlight > 0 && nowMs() < until) await new Promise((r) => setTimeout(r, 50));
  server.close();
  process.off("SIGINT", ignore);
  for (const [s, h] of handlers) process.off(s, h);
  return exit;
}
