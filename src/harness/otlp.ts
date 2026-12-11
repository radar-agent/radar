// OpenTelemetry log events from an OTLP/JSON export request (opentelemetry-proto's ExportLogsServiceRequest, JSON
// encoding): each log record flattened to its name, its time and its attributes, the resource's included.
import { nowMs } from "../lib/time.ts";
import type { OtlpEvent } from "./harness.ts";

type AnyValue = {
  stringValue?: string;
  boolValue?: boolean;
  intValue?: string | number;
  doubleValue?: number;
  arrayValue?: unknown;
  kvlistValue?: unknown;
  bytesValue?: string;
};
type KeyValue = { key?: string; value?: AnyValue };
type LogRecord = {
  timeUnixNano?: string | number;
  observedTimeUnixNano?: string | number;
  eventName?: string;
  body?: AnyValue;
  attributes?: KeyValue[];
};
type Request = { resourceLogs?: { resource?: { attributes?: KeyValue[] }; scopeLogs?: { logRecords?: LogRecord[] }[] }[] };

/** A typed value as a plain one; arrays, maps and bytes aren't kept (no event Radar reads carries one). */
function plain(v: AnyValue | undefined): string | number | boolean | null {
  if (!v) return null;
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.boolValue !== undefined) return v.boolValue;
  if (v.intValue !== undefined) return Number(v.intValue);
  if (v.doubleValue !== undefined) return v.doubleValue;
  return null;
}

const attrs = (kvs: KeyValue[] | undefined) =>
  Object.fromEntries((kvs ?? []).filter((kv) => kv.key).map((kv) => [kv.key as string, plain(kv.value)]));

/** Epoch ms from OTLP's nanoseconds (a string, as JSON carries 64-bit integers). */
const ms = (nano: string | number | undefined): number => {
  if (nano === undefined) return Number.NaN;
  try {
    return Number(BigInt(String(nano)) / 1_000_000n);
  } catch {
    return Number.NaN;
  }
};

/** The events in one export request. A record's name is its `event.name` attribute, else its eventName field, else its
 *  body when that's a string; one with none is skipped. Its time is when it happened, else when it was seen. */
export function otlpEvents(body: unknown): OtlpEvent[] {
  const out: OtlpEvent[] = [];
  for (const rl of (body as Request)?.resourceLogs ?? []) {
    const resource = attrs(rl.resource?.attributes);
    for (const sl of rl.scopeLogs ?? [])
      for (const r of sl.logRecords ?? []) {
        const a = { ...resource, ...attrs(r.attributes) };
        const bodyName = plain(r.body);
        const name = String(a["event.name"] ?? r.eventName ?? (typeof bodyName === "string" ? bodyName : ""));
        if (!name) continue;
        let at = ms(r.timeUnixNano);
        if (!Number.isFinite(at) || at <= 0) at = ms(r.observedTimeUnixNano);
        if (!Number.isFinite(at) || at <= 0) at = nowMs();
        out.push({ name, at, attrs: a });
      }
  }
  return out;
}

/** An attribute as a number (harnesses send counts as numbers or as strings); null when it isn't one. */
export function attrNum(e: OtlpEvent, key: string): number | null {
  const v = e.attrs[key];
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** An attribute as text; null when absent or empty. */
export function attrStr(e: OtlpEvent, key: string): string | null {
  const v = e.attrs[key];
  return v === null || v === undefined || v === "" ? null : String(v);
}

/** An attribute as a yes or no ("true"/"false" strings included); null when absent. */
export function attrBool(e: OtlpEvent, key: string): boolean | null {
  const v = e.attrs[key];
  if (typeof v === "boolean") return v;
  if (v === "true") return true;
  if (v === "false") return false;
  return null;
}
