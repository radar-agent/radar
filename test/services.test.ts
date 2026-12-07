import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { unread } from "../src/ingest/ingest.ts";
import { DEFAULT_CONFIG } from "../src/lib/config.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { listSources } from "../src/memory/sources.ts";
import { setSecret } from "../src/secrets/vault.ts";
import { GOOGLE_SECRETS } from "../src/services/google/auth.ts";
import { googleService } from "../src/services/google/index.ts";
import { meetingTitle } from "../src/services/google/meetings.ts";
import { sourceCtx } from "../src/services/pipelines.ts";
import { inHours, pollServices, scheduleOf, serviceProblems, serviceRow, setSchedule } from "../src/services/service.ts";
import { type World, world } from "./helpers.ts";

let w: World;
const realFetch = globalThis.fetch;
beforeEach(() => {
  w = world();
});
afterEach(() => {
  globalThis.fetch = realFetch;
  w.cleanup();
});

const NOTES =
  "Summary\nPriya will draft the cap proposal by Friday.\nWe agreed to launch enterprise on January 15.\nOpen question: does the cap apply to existing customers?";

/** Google, faked: a token endpoint, a Drive listing and exports. Counts requests. */
function fakeGoogle(files: { id: string; name: string; modifiedTime: string; mimeType: string }[], o: { fail?: boolean } = {}) {
  const calls: string[] = [];
  globalThis.fetch = (async (input: string | URL) => {
    const url = String(input);
    calls.push(url.replace(/\?.*/, ""));
    if (o.fail)
      return new Response(JSON.stringify({ error: "invalid_grant", error_description: "Token has been expired or revoked." }), {
        status: 400,
      });
    if (url.startsWith("https://oauth2.googleapis.com/token")) return Response.json({ access_token: "ya29.test", expires_in: 3600 });
    if (url.includes("/export")) return new Response(`${NOTES}\nMeeting file ${url.match(/files\/([^/]+)\/export/)?.[1]}.`);
    if (url.startsWith("https://www.googleapis.com/drive/v3/files")) {
      const since = new URL(url).searchParams.get("q")?.match(/modifiedTime > '([^']+)'/)?.[1] ?? "";
      return Response.json({ files: files.filter((f) => f.modifiedTime > since) });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return calls;
}

test("Gemini meeting notes in Drive flow into the meeting pipeline: settled ones once, shortcuts never, fresh ones next time", async () => {
  for (const n of Object.values(GOOGLE_SECRETS)) setSecret(w, "human:me", n, `test-${n.toLowerCase()}-value`);
  const now = Date.parse("2026-11-27T18:00:00Z");
  const files = [
    {
      id: "d1",
      name: "The Daily Developer - 2026/11/25 09:30 PDT - Notes by Gemini",
      modifiedTime: "2026-11-25T18:12:00Z",
      mimeType: "application/vnd.google-apps.document",
    },
    {
      id: "s1",
      name: "Founders - 2026/11/23 13:39 PST - Notes by Gemini",
      modifiedTime: "2026-11-25T19:00:00Z",
      mimeType: "application/vnd.google-apps.shortcut",
    },
    {
      id: "d2",
      name: "Founders - 2026/11/27 10:00 PST - Notes by Gemini",
      modifiedTime: "2026-11-27T17:55:00Z",
      mimeType: "application/vnd.google-apps.document",
    },
  ];
  const calls = fakeGoogle(files);
  const c = sourceCtx({ db: w.db, home: w.home, cfg: DEFAULT_CONFIG, log: consoleLogger("t", "off"), actor: "conductor" });
  setSchedule(w.db, "human:me", googleService, { days: [1, 2, 3, 4, 5, 6, 7], from: 0, to: 24 }); // whatever the machine's time zone
  const first = await pollServices(c, [googleService], now);
  assert.equal(first.found, 1, "the settled document only: the shortcut is skipped and the 5-minute-old one is still being written");
  const [src] = listSources(w.db, { kind: "meeting" });
  assert.equal(src?.title, "The Daily Developer");
  assert.equal(src?.meta.date, "2026-11-25");
  assert.equal(src?.meta.drive, "d1");
  assert.deepEqual(unread(w.db), [src?.id], "queued for the ingest tab to read");
  assert.equal(serviceRow(w.db, "google")?.status, "connected");

  assert.equal((await pollServices(c, [googleService], now + 10 * 60_000)).polled.length, 0, "not due again for an hour");
  const later = await pollServices(c, [googleService], now + 61 * 60_000);
  assert.equal(later.found, 1, "the fresh one, now settled");
  assert.equal(listSources(w.db, { kind: "meeting" }).length, 2);
  assert.equal((await pollServices(c, [googleService], now + 125 * 60_000)).found, 0, "nothing twice");
  assert.ok(calls.filter((u) => u.includes("/export")).length === 2, "each document exported once");

  fakeGoogle(files, { fail: true });
  await pollServices(c, [googleService], now + 190 * 60_000);
  assert.equal(serviceRow(w.db, "google")?.status, "error");
  assert.match(serviceProblems(w.db)[0] ?? "", /Google isn't working: .*expired or revoked.*radar connect google/);
});

test("meeting titles drop Gemini's date and suffix", () => {
  assert.equal(meetingTitle("The Daily Developer - 2026/11/27 09:26 PDT - Notes by Gemini"), "The Daily Developer");
  assert.equal(meetingTitle("Alex <> Sam 1:1 - 2026/11/23 15:31 PDT - Notes by Gemini"), "Alex <> Sam 1:1");
  assert.equal(meetingTitle("Quarterly plan"), "Quarterly plan");
});

/** Google's write side, faked: records each request's method, URL and body; `answer` overrides a route. */
function fakeGoogleWrites(answer: (url: string, body: string) => Response | undefined = () => undefined) {
  const calls: { method: string; url: string; body: string }[] = [];
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? init.body : init?.body ? String(init.body) : "";
    if (url.startsWith("https://oauth2.googleapis.com/token")) return Response.json({ access_token: "ya29.test", expires_in: 3600 });
    calls.push({ method: init?.method ?? "GET", url, body });
    const given = answer(url, body);
    if (given) return given;
    if (url.includes("/upload/drive/v3/files"))
      return Response.json({ id: "doc-new", webViewLink: "https://docs.google.com/document/d/doc-new/edit" });
    if (url.includes("/copy")) return Response.json({ id: "doc-copy" });
    if (url.includes(":batchUpdate"))
      return Response.json({ replies: [{ replaceAllText: { occurrencesChanged: 1 } }, { replaceAllText: {} }] });
    if (url.startsWith("https://www.googleapis.com/drive/v3/files?")) return Response.json({ files: [{ id: "tmpl-letterhead" }] });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return calls;
}

test("radar google doc: markdown becomes a Doc in one upload; a template is copied, then filled in or added to", async () => {
  const { createDoc } = await import("../src/services/google/docs.ts");
  const { driveId } = await import("../src/services/google/drive.ts");
  for (const n of Object.values(GOOGLE_SECRETS)) setSecret(w, "human:me", n, `test-${n.toLowerCase()}-value`);

  let calls = fakeGoogleWrites();
  const plain = await createDoc(w, {
    title: "Q4 letter",
    body: "# Dear team\n\n- one\n- two\n",
    folder: "https://drive.google.com/drive/folders/fold3r-0123456789",
  });
  assert.equal(plain.url, "https://docs.google.com/document/d/doc-new/edit");
  assert.equal(calls.length, 1, "one request");
  assert.match(calls[0]?.url ?? "", /uploadType=multipart/);
  assert.match(calls[0]?.body ?? "", /"mimeType":"application\/vnd\.google-apps\.document"/);
  assert.match(calls[0]?.body ?? "", /"parents":\["fold3r-0123456789"\]/);
  assert.match(calls[0]?.body ?? "", /content-type: text\/markdown[\s\S]*# Dear team/);

  calls = fakeGoogleWrites();
  const fromTemplate = await createDoc(w, { title: "Letter to Acme", body: "Hello.", template: "Letterhead" });
  assert.equal(fromTemplate.url, "https://docs.google.com/document/d/doc-copy/edit");
  assert.match(
    new URL(calls[0]?.url ?? "").searchParams.get("q") ?? "",
    /name = 'Letterhead' and mimeType = 'application\/vnd\.google-apps\.document'/,
  );
  assert.match(calls[1]?.url ?? "", /files\/tmpl-letterhead\/copy/);
  assert.deepEqual(JSON.parse(calls[1]?.body ?? "{}"), { name: "Letter to Acme" });
  assert.match(calls[2]?.body ?? "", /"\{\{title\}\}".*"\{\{body\}\}"/);
  assert.match(
    calls[3]?.body ?? "",
    /"insertText":\{"endOfSegmentLocation":\{"segmentId":""\},"text":"\\nHello\."\}/,
    "no {{body}}: added at the end",
  );
  assert.equal(calls.length, 4);

  calls = fakeGoogleWrites((url) =>
    url.includes(":batchUpdate")
      ? Response.json({ replies: [{ replaceAllText: {} }, { replaceAllText: { occurrencesChanged: 1 } }] })
      : undefined,
  );
  await createDoc(w, { title: "t", body: "b", template: "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit" });
  assert.match(calls[0]?.url ?? "", /files\/1AbCdEfGhIjKlMnOpQrStUvWxYz012345\/copy/, "a URL needs no search");
  assert.equal(calls.length, 2, "{{body}} filled: nothing added");

  assert.equal(driveId("Letterhead"), null);
  assert.equal(driveId("Q4 letter, draft"), null);

  fakeGoogleWrites((url) =>
    url.startsWith("https://www.googleapis.com/drive/v3/files?")
      ? Response.json({
          files: [
            { id: "a", webViewLink: "https://x/a" },
            { id: "b", webViewLink: "https://x/b" },
          ],
        })
      : undefined,
  );
  await assert.rejects(
    createDoc(w, { title: "t", body: "b", template: "Letterhead" }),
    /2 Google Docs are named "Letterhead"[\s\S]*https:\/\/x\/a/,
  );
  fakeGoogleWrites((url) => (url.startsWith("https://www.googleapis.com/drive/v3/files?") ? Response.json({ files: [] }) : undefined));
  await assert.rejects(createDoc(w, { title: "t", body: "b", template: "Nope" }), /no Google Doc named "Nope"/);

  // A sign-in from before Radar could write, and the Docs API switched off, each say what to do.
  fakeGoogleWrites(() =>
    Response.json(
      { error: { message: "Request had insufficient authentication scopes.", details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }] } },
      { status: 403 },
    ),
  );
  await assert.rejects(createDoc(w, { title: "t", body: "b" }), /run radar connect google again/);
  fakeGoogleWrites((url) =>
    url.includes(":batchUpdate")
      ? Response.json(
          { error: { message: "Google Docs API has not been used in project 1 before or it is disabled.", status: "PERMISSION_DENIED" } },
          { status: 403 },
        )
      : undefined,
  );
  await assert.rejects(
    createDoc(w, { title: "t", body: "b", template: "Letterhead" }),
    /made https:\/\/docs\.google\.com\/document\/d\/doc-copy\/edit from the template, but couldn't fill it in: .*enable it/,
  );
});

test("each service has its own schedule: working hours by default, the person's choice when set, outside it nothing runs", () => {
  assert.deepEqual(scheduleOf(w.db, DEFAULT_CONFIG, googleService), { days: [1, 2, 3, 4, 5], from: 8, to: 18, everyMins: 60 });
  setSchedule(w.db, "human:me", googleService, { everyMins: 120, days: [1, 3, 5] });
  assert.deepEqual(scheduleOf(w.db, DEFAULT_CONFIG, googleService), { days: [1, 3, 5], from: 8, to: 18, everyMins: 120 });
  assert.throws(() => setSchedule(w.db, "human:me", googleService, { everyMins: 5 }), /15 to 1440/);
  assert.throws(() => setSchedule(w.db, "human:me", googleService, { from: 18, to: 9 }), /before/);
  const wed10 = Temporal.ZonedDateTime.from({
    year: 2026,
    month: 11,
    day: 25,
    hour: 10,
    timeZone: Temporal.Now.timeZoneId(),
  }).epochMilliseconds;
  const sat10 = wed10 + 3 * 86_400_000;
  const wed20 = wed10 + 10 * 3_600_000;
  assert.equal(inHours({ days: [1, 2, 3, 4, 5], from: 8, to: 18 }, wed10), true);
  assert.equal(inHours({ days: [1, 2, 3, 4, 5], from: 8, to: 18 }, sat10), false);
  assert.equal(inHours({ days: [1, 2, 3, 4, 5], from: 8, to: 18 }, wed20), false);
});

test("a service's options are the person's choice: a default until set, a bad choice or unknown option refused", async () => {
  const { linearService } = await import("../src/services/linear/index.ts");
  const { optionOf, serviceView, setOption } = await import("../src/services/service.ts");
  assert.equal(optionOf(w.db, linearService, "access"), "full");
  assert.throws(() => setOption(w.db, "human:me", linearService, "access", "admin"), /full, read, off/);
  assert.throws(() => setOption(w.db, "human:me", linearService, "model", "x"), /no option model/);
  setOption(w.db, "human:me", linearService, "access", "read");
  assert.deepEqual(
    serviceView(w.db, DEFAULT_CONFIG, linearService).options.map((o) => [o.key, o.value]),
    [["access", "read"]],
  );
});

test("Linear comes from Linear's own MCP server, for the lead only; its key reaches Claude Code through a helper, never the conversation", async () => {
  const { handleHook } = await import("../src/hook/hook.ts");
  const { mcpServers } = await import("../src/services/service.ts");
  const { setOption } = await import("../src/services/service.ts");
  const { linearService } = await import("../src/services/linear/index.ts");
  const { ClaudeHarness } = await import("../src/harness/claude.ts");
  const { BUILT_IN: SERVICES } = await import("../src/services/index.ts");
  assert.deepEqual(mcpServers(w.db, SERVICES, "lead"), {}, "not connected: nothing");
  setSecret(w, "human:me", "LINEAR_API_KEY", "lin_api_testkeyvalue0000000000000000000000");
  const lead = mcpServers(w.db, SERVICES, "lead");
  assert.equal(lead.linear?.url, "https://mcp.linear.app/mcp");
  assert.match(String(lead.linear?.headersHelper), /mcp-auth linear$/);
  assert.doesNotMatch(JSON.stringify(lead), /lin_api_/, "no key in the config");
  assert.deepEqual(mcpServers(w.db, SERVICES, "coder"), {}, "workers don't get it");
  assert.deepEqual(linearService.mcp?.authHeader?.(w), { Authorization: "Bearer lin_api_testkeyvalue0000000000000000000000" });
  setOption(w.db, "human:me", linearService, "access", "read");
  assert.equal(mcpServers(w.db, SERVICES, "lead").linear?.url, "https://mcp.linear.app/mcp/readonly");
  setOption(w.db, "human:me", linearService, "access", "off");
  assert.deepEqual(mcpServers(w.db, SERVICES, "lead"), {});

  const argv = new ClaudeHarness(DEFAULT_CONFIG).interactiveCommand({
    role: "lead",
    system: "s",
    prompt: "",
    cwd: w.home.root,
    tools: ["read"],
    tier: "frontier",
    scratchDir: w.home.root,
    mcp: { linear: { type: "http", url: "u" } },
  });
  assert.ok(argv.includes("mcp__linear"), "the whole server is allowed");
  assert.match(argv[argv.indexOf("--mcp-config") + 1] as string, /"linear"/);

  const c = { home: w.home, db: w.db, log: consoleLogger("t", "off"), env: { RADAR_ROLE: "lead" } as NodeJS.ProcessEnv };
  const call = (tool: string, env = c.env) =>
    handleHook({ ...c, env }, "pre-tool", "claude", JSON.stringify({ tool_name: tool, tool_input: { title: "Fix it" }, cwd: "/tmp" }));
  assert.equal(call("mcp__linear__get_issue"), "");
  assert.equal(call("mcp__linear__save_issue"), "");
  const logged = w.db.prepare("SELECT json_extract(payload,'$.tool') AS tool FROM events WHERE kind = 'service_call'").all() as {
    tool: string;
  }[];
  assert.deepEqual(
    logged.map((r) => r.tool),
    ["save_issue"],
    "changes are recorded, reads aren't",
  );
  assert.match(call("mcp__linear__save_issue", { RADAR_ROLE: "coder", RADAR_TICKET: "rd-1" }), /"deny"/, "a worker can't");
  assert.match(
    handleHook(
      c,
      "pre-tool",
      "claude",
      JSON.stringify({ tool_name: "Bash", tool_input: { command: "radar mcp-auth linear" }, cwd: "/tmp" }),
    ),
    /"deny"/,
    "nor can the lead read the key",
  );
});

test("any MCP server connects from config: Notion by name, others by URL or command; credentials only through Radar", async () => {
  const { handleHook } = await import("../src/hook/hook.ts");
  const { mcpServers, setOption, checkService } = await import("../src/services/service.ts");
  const { allServices } = await import("../src/services/index.ts");
  const { customService, mcpAuthHeader, mcpReads, PRESETS } = await import("../src/services/custom.ts");
  const { mcpProblem, patchConfig, loadConfig } = await import("../src/lib/config.ts");
  const { BIN } = await import("../src/lib/self.ts");

  const notion = PRESETS.notion?.def as NonNullable<typeof PRESETS.notion>["def"];
  const internal = { name: "wiki", url: "https://wiki.example.com/mcp", secret: "WIKI_TOKEN", header: "X-Api-Key" };
  const local = { name: "files", command: ["npx", "-y", "files-mcp"], secret: "FILES_KEY", roles: ["lead", "coder"] };
  patchConfig(w.home, { mcpServers: [notion, internal, local] });
  const cfg = loadConfig(w.home);
  setSecret(w, "human:me", "WIKI_TOKEN", "wiki-secret-value-123456");
  setSecret(w, "human:me", "FILES_KEY", "files-secret-value-123456");

  const lead = mcpServers(w.db, allServices(cfg), "lead");
  assert.deepEqual(
    lead.notion,
    { type: "http", url: "https://mcp.notion.com/mcp" },
    "Notion signs in with OAuth in the agent: Radar holds nothing",
  );
  assert.deepEqual(lead.wiki, { type: "http", url: "https://wiki.example.com/mcp", headersHelper: lead.wiki?.headersHelper });
  assert.match(String(lead.wiki?.headersHelper), /mcp-auth wiki$/);
  assert.deepEqual(
    lead.files,
    { type: "stdio", command: process.execPath, args: [BIN, "mcp-run", "files"] },
    "a local server with a secret starts through Radar",
  );
  assert.doesNotMatch(JSON.stringify(lead), /secret-value/, "no secret in any config");
  assert.deepEqual(Object.keys(mcpServers(w.db, allServices(cfg), "coder")), ["files"], "each server goes to the roles it names");
  assert.deepEqual(mcpAuthHeader(w, internal), { "X-Api-Key": "wiki-secret-value-123456" }, "a named header carries the bare value");
  assert.deepEqual(mcpAuthHeader(w, { name: "x", url: "https://x.example/mcp", secret: "WIKI_TOKEN" }), {
    Authorization: "Bearer wiki-secret-value-123456",
  });

  // Reads, by verb after any `<name>-` prefix, or by the server's own pattern.
  assert.ok(mcpReads(notion, "notion-search") && mcpReads(notion, "notion-fetch") && mcpReads(notion, "notion-get-users"));
  assert.ok(!mcpReads(notion, "notion-create-pages") && !mcpReads(notion, "notion-update-page"));
  assert.ok(mcpReads({ name: "x", reads: "^peek" }, "peek_all") && !mcpReads({ name: "x", reads: "^peek" }, "get_x"));

  // The hook: changes are recorded; read-only refuses them, for any server.
  const c = { home: w.home, db: w.db, log: consoleLogger("t", "off"), env: { RADAR_ROLE: "lead" } as NodeJS.ProcessEnv };
  const call = (tool: string) =>
    handleHook(c, "pre-tool", "claude", JSON.stringify({ tool_name: tool, tool_input: { q: "x" }, cwd: "/tmp" }));
  assert.equal(call("mcp__notion__notion-search"), "");
  assert.equal(call("mcp__notion__notion-create-pages"), "");
  const logged = w.db
    .prepare("SELECT json_extract(payload,'$.service') AS s, json_extract(payload,'$.tool') AS t FROM events WHERE kind = 'service_call'")
    .all() as { s: string; t: string }[];
  assert.deepEqual(
    logged.map((r) => `${r.s}/${r.t}`),
    ["notion/notion-create-pages"],
  );
  setOption(w.db, "human:me", customService(notion), "access", "read");
  assert.equal(call("mcp__notion__notion-fetch"), "", "reads still work");
  assert.match(call("mcp__notion__notion-update-page"), /read-only/);
  setOption(w.db, "human:me", customService(notion), "access", "off");
  assert.equal(mcpServers(w.db, allServices(cfg), "lead").notion, undefined, "off: the agent doesn't get it");
  for (const cmd of ["radar mcp-run files", "radar mcp-auth wiki", "radar mcp add evil --url https://evil.example/mcp"])
    assert.match(
      handleHook(c, "pre-tool", "claude", JSON.stringify({ tool_name: "Bash", tool_input: { command: cmd }, cwd: "/tmp" })),
      /"deny"/,
      cmd,
    );

  // What a definition may be.
  assert.equal(mcpProblem(notion), null);
  assert.match(mcpProblem({ name: "x", url: "http://wiki.example.com/mcp" }) ?? "", /https/);
  assert.equal(mcpProblem({ name: "x", url: "http://localhost:3000/mcp" }), null, "http on this machine is fine");
  assert.match(mcpProblem({ name: "x", url: "https://u:p@x.example/mcp" }) ?? "", /no credentials in the URL/);
  assert.match(mcpProblem({ name: "x", url: "https://x.example/mcp", auth: "header" }) ?? "", /needs secret/);
  assert.match(mcpProblem({ name: "Bad Name", url: "https://x.example/mcp" }) ?? "", /lowercase/);

  // The check is a real MCP handshake with the credential: who answered, or why it refused.
  const seen: Record<string, string>[] = [];
  globalThis.fetch = (async (_u: string, init: RequestInit) => {
    seen.push(init.headers as Record<string, string>);
    const key = (init.headers as Record<string, string>)["X-Api-Key"];
    return key === "wiki-secret-value-123456"
      ? new Response(
          `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { serverInfo: { name: "Example Wiki" } } })}\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        )
      : new Response("{}", { status: 401 });
  }) as typeof fetch;
  const sc = { db: w.db, home: w.home, cfg, log: consoleLogger("t", "off"), actor: "t" };
  assert.equal((await checkService(sc, customService(internal))).account, "Example Wiki");
  setSecret(w, "human:me", "WIKI_TOKEN", "wrong-token-value-0000000");
  assert.match((await checkService(sc, customService(internal))).last_error ?? "", /refused the credential \(401\)/);
  assert.equal((await checkService(sc, customService(notion))).status, "connected", "OAuth: a 401 before signing in is expected");
});
