// Google (src/services/google/) against a fake Google: finding files by words or part of a name, templates (a .docx
// one becomes a Google Doc), editing Docs, Sheets as CSV, decks as text, free times, and shares and invitations,
// which email other people and so wait for the person.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { DEFAULT_CONFIG } from "../src/lib/config.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { setSecret } from "../src/secrets/vault.ts";
import { runAction } from "../src/services/actions.ts";
import { GOOGLE_SECRETS } from "../src/services/google/auth.ts";
import { freeSlots } from "../src/services/google/calendar.ts";
import { createDoc } from "../src/services/google/docs.ts";
import { driveId } from "../src/services/google/drive.ts";
import { googleService } from "../src/services/google/index.ts";
import { parseCsv, toCsv } from "../src/services/google/sheets.ts";
import { waitingOutbox } from "../src/services/outbox.ts";
import type { ServiceCtx } from "../src/services/service.ts";
import { type World, world } from "./helpers.ts";

let w: World;
const realFetch = globalThis.fetch;
beforeEach(() => {
  w = world();
  for (const n of Object.values(GOOGLE_SECRETS)) setSecret(w, "human:me", n, `test-${n.toLowerCase()}-value`);
});
afterEach(() => {
  globalThis.fetch = realFetch;
  w.cleanup();
});

const GDOC = "application/vnd.google-apps.document";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
type Call = { method: string; url: URL; body: string };

/** Google, faked: each request is recorded; `route` answers it, or it gets a 404. */
function fakeGoogle(route: (c: Call) => unknown) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.host === "oauth2.googleapis.com") return Response.json({ access_token: "ya29.test", expires_in: 3600 });
    const b = init?.body;
    const body = b instanceof Uint8Array ? new TextDecoder().decode(b) : typeof b === "string" ? b : "";
    const call = { method: init?.method ?? "GET", url, body };
    calls.push(call);
    const answer = route(call);
    if (answer instanceof Response) return answer;
    return answer === undefined ? new Response("{}", { status: 404 }) : Response.json(answer);
  }) as typeof fetch;
  return calls;
}
const q = (c: Call | undefined) => c?.url.searchParams.get("q") ?? "";
const json = (c: Call | undefined) => JSON.parse(c?.body || "{}");
const ctx = (role: string | null = "lead"): ServiceCtx => ({
  db: w.db,
  home: w.home,
  cfg: DEFAULT_CONFIG,
  log: consoleLogger("t", "off"),
  actor: role ? `agent:${role}` : "human:me",
  role,
});
const args = (pos: string[], flags: Record<string, string | string[]> = {}) => ({
  pos,
  flags: new Map(Object.entries(flags).map(([k, v]) => [k, Array.isArray(v) ? v : [v]])),
});
const run = (verb: string, a: ReturnType<typeof args>, role: string | null = "lead") => runAction(ctx(role), googleService, verb, a);
const file = (id: string, name: string, mimeType = GDOC) => ({
  id,
  name,
  mimeType,
  modifiedTime: "2026-12-01T10:00:00Z",
  webViewLink: `https://docs.google.com/document/d/${id}/edit`,
});

test("search finds files by the words in their name or text, of one kind if asked; files are named by URL, id or part of a name", async () => {
  let calls = fakeGoogle((c) => (c.url.pathname === "/drive/v3/files" ? { files: [file("d1", "Acme proposal")] } : undefined));
  assert.match(await run("search", args(["acme", "proposal"], { type: "doc" })), /2026-12-01 \s+doc\s+Acme proposal\s+https:\/\/docs/);
  assert.match(q(calls[0]), /name contains 'acme proposal' or fullText contains 'acme proposal'/);
  assert.match(q(calls[0]), /mimeType = 'application\/vnd\.google-apps\.document' or mimeType = '.*wordprocessingml/);
  assert.equal(calls[0]?.url.searchParams.get("includeItemsFromAllDrives"), "true", "shared drives too");

  // A name: no exact match, so part of a name; one file is enough.
  calls = fakeGoogle((c) => {
    if (c.url.pathname.endsWith("/copy")) return file("new1", "Letter to Acme");
    if (c.url.pathname !== "/drive/v3/files") return undefined;
    return q(c).includes("name = ") ? { files: [] } : { files: [file("lh1", "Letterhead 2026", DOCX)] };
  });
  await run("copy", args(["letterhead"], { title: "Letter to Acme" }));
  assert.match(q(calls[0]), /name = 'letterhead'/);
  assert.match(q(calls[1]), /name contains 'letterhead'/);
  assert.equal(calls[2]?.url.pathname, "/drive/v3/files/lh1/copy");
  assert.deepEqual(json(calls[2]), { name: "Letter to Acme", mimeType: GDOC }, "a .docx copied becomes a Google Doc");

  // Two that match: the error lists them, so the agent can pick by URL.
  fakeGoogle((c) => (c.url.pathname === "/drive/v3/files" ? { files: [file("a1", "Plan A"), file("b1", "Plan B")] } : undefined));
  await assert.rejects(run("info", args(["Plan"])), /2 files match "Plan"[\s\S]*Plan A[\s\S]*Plan B/);
  fakeGoogle((c) => (c.url.pathname === "/drive/v3/files" ? { files: [] } : undefined));
  await assert.rejects(run("info", args(["Nope"])), /nothing in Drive is named like "Nope".*radar google search/);

  assert.equal(driveId("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit#gid=0"), "1AbCdEfGhIjKlMnOpQrStUvWxYz");
  assert.equal(driveId("https://drive.google.com/drive/folders/fold3r-0123456789"), "fold3r-0123456789");
  assert.equal(driveId("Q4 letter, draft"), null);
});

test("templates lists Docs, Sheets and decks named as templates, or everything in the folder given", async () => {
  const calls = fakeGoogle((c) => {
    if (c.url.pathname === "/drive/v3/files" && q(c).includes("name = 'Templates'"))
      return { files: [{ ...file("fold3r-0123456789", "Templates"), mimeType: "application/vnd.google-apps.folder" }] };
    if (c.url.pathname === "/drive/v3/files") return { files: [file("lh1", "Letterhead", DOCX), file("q1", "Quote template")] };
    return undefined;
  });
  const out = await run("templates", args([]));
  assert.match(out, /doc\s+Letterhead[\s\S]*doc\s+Quote template/);
  assert.match(q(calls[0]), /name contains 'template'.*name contains 'letterhead'/);
  assert.equal(calls[0]?.url.searchParams.get("orderBy"), "name");
  await run("templates", args([], { in: "Templates" }));
  assert.match(q(calls.at(-1)), /'fold3r-0123456789' in parents/);
});

test("radar google doc: markdown becomes a Doc in one upload; a template is copied, then filled in or added to", async () => {
  let calls = fakeGoogle((c) => {
    if (c.url.pathname === "/upload/drive/v3/files") return file("doc-new", "Q4 letter");
    return undefined;
  });
  const plain = await createDoc(w, {
    title: "Q4 letter",
    body: "# Dear team\n\n- one\n- two\n",
    folder: "https://drive.google.com/drive/folders/fold3r-0123456789",
  });
  assert.equal(plain.url, "https://docs.google.com/document/d/doc-new/edit");
  assert.equal(calls.length, 1, "one request");
  assert.equal(calls[0]?.url.searchParams.get("uploadType"), "multipart");
  assert.match(calls[0]?.body ?? "", /"mimeType":"application\/vnd\.google-apps\.document"/);
  assert.match(calls[0]?.body ?? "", /"parents":\["fold3r-0123456789"\]/);
  assert.match(calls[0]?.body ?? "", /content-type: text\/markdown[\s\S]*# Dear team/);

  // A template by name, without {{body}}: copied, filled, then the body added at its end.
  const templated = (replies: object[]) =>
    fakeGoogle((c) => {
      if (c.url.pathname === "/drive/v3/files") return { files: [file("tmpl", "Letterhead", DOCX)] };
      if (c.url.pathname.endsWith("/copy")) return file("doc-copy", "Letter to Acme");
      if (c.url.pathname.endsWith(":batchUpdate")) return { replies };
      if (c.url.pathname.startsWith("/drive/v3/files/")) return file("tmpl", "Letterhead");
      return undefined;
    });
  calls = templated([{ replaceAllText: { occurrencesChanged: 1 } }, { replaceAllText: {} }]);
  const made = await createDoc(w, { title: "Letter to Acme", body: "Hello.", template: "Letterhead", fill: { client: "Acme" } });
  assert.equal(made.url, "https://docs.google.com/document/d/doc-copy/edit");
  assert.equal(calls[1]?.url.pathname, "/drive/v3/files/tmpl/copy");
  assert.deepEqual(json(calls[1]), { name: "Letter to Acme", mimeType: GDOC }, "the .docx letterhead becomes a Google Doc");
  assert.match(calls[2]?.body ?? "", /"\{\{title\}\}".*"\{\{body\}\}".*"\{\{client\}\}".*"Acme"/);
  assert.match(calls[3]?.body ?? "", /"insertText":\{"endOfSegmentLocation":\{"segmentId":""\},"text":"\\nHello\."\}/);
  assert.equal(calls.length, 4);

  // By URL, with {{body}} filled: nothing to search, nothing added.
  calls = templated([{ replaceAllText: {} }, { replaceAllText: { occurrencesChanged: 1 } }]);
  await createDoc(w, { title: "t", body: "b", template: "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit" });
  assert.equal(calls[0]?.url.pathname, "/drive/v3/files/1AbCdEfGhIjKlMnOpQrStUvWxYz012345");
  assert.equal(calls.length, 3);

  // A sign-in from before Radar could write, and the Docs API switched off, each say what to do.
  fakeGoogle(() =>
    Response.json(
      { error: { message: "Request had insufficient authentication scopes.", details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }] } },
      { status: 403 },
    ),
  );
  await assert.rejects(createDoc(w, { title: "t", body: "b" }), /run radar connect google again/);
  fakeGoogle((c) => {
    if (c.url.pathname.endsWith(":batchUpdate"))
      return Response.json(
        { error: { message: "Google Docs API has not been used in project 1 before or it is disabled.", status: "PERMISSION_DENIED" } },
        { status: 403 },
      );
    if (c.url.pathname === "/drive/v3/files") return { files: [file("tmpl", "Letterhead")] };
    if (c.url.pathname.endsWith("/copy")) return file("doc-copy", "t");
    return undefined;
  });
  await assert.rejects(
    createDoc(w, { title: "t", body: "b", template: "Letterhead" }),
    /made https:\/\/docs\.google\.com\/document\/d\/doc-copy\/edit from the template, but couldn't fill it in: .*enable it/,
  );
});

test("edit changes an existing Doc: replaced text, filled placeholders, text at its end; a .docx is refused", async () => {
  const calls = fakeGoogle((c) => {
    if (c.url.pathname === "/drive/v3/files/1AbCdEfGhIjKlMnOpQrStUvWxYz") return file("1AbCdEfGhIjKlMnOpQrStUvWxYz", "Plan");
    if (c.url.pathname.endsWith(":batchUpdate")) return { replies: [{ replaceAllText: { occurrencesChanged: 3 } }, {}] };
    return undefined;
  });
  const notes = join(w.dir, "more.md");
  writeFileSync(notes, "Next steps: ship it.");
  const out = await run("edit", args(["1AbCdEfGhIjKlMnOpQrStUvWxYz"], { replace: "Q3", with: "Q4", append: notes }));
  assert.match(out, /Plan changed \(3 replacements\)/);
  const reqs = json(calls[1]).requests;
  assert.deepEqual(reqs[0], { replaceAllText: { containsText: { text: "Q3", matchCase: true }, replaceText: "Q4" } });
  assert.equal(reqs[1].insertText.text, "\nNext steps: ship it.");
  await assert.rejects(run("edit", args(["1AbCdEfGhIjKlMnOpQrStUvWxYz"])), /say what to change/);

  fakeGoogle((c) => (c.url.pathname.startsWith("/drive/v3/files/") ? file("x", "Old.docx", DOCX) : undefined));
  await assert.rejects(run("edit", args(["1AbCdEfGhIjKlMnOpQrStUvWxYz"], { append: notes })), /isn't a Google Doc.*radar google copy/);
});

test("sheets go in and out as CSV: read a range, write rows with formulas as typed, append after the last row", async () => {
  assert.deepEqual(parseCsv('a,"b, c","say ""hi"""\n1,=SUM(A1:A2),\r\n'), [
    ["a", "b, c", 'say "hi"'],
    ["1", "=SUM(A1:A2)", ""],
  ]);
  assert.equal(
    toCsv([
      ["a", "b, c", 'say "hi"'],
      [1, null],
    ]),
    'a,"b, c","say ""hi"""\n1,',
  );

  const id = "1SheetIdAbCdEfGhIjKlMnOpQr";
  const sheet = { ...file(id, "Pipeline"), mimeType: "application/vnd.google-apps.spreadsheet" };
  const calls = fakeGoogle((c) => {
    if (c.url.pathname === `/drive/v3/files/${id}`) return sheet;
    if (c.url.pathname.endsWith(":append")) return { updates: { updatedRows: 2, updatedRange: "Deals!A7:C8" } };
    if (c.method === "PUT") return { updatedCells: 4, updatedRange: "Deals!A1:B2" };
    if (c.url.pathname.includes("/values/"))
      return {
        values: [
          ["Name", "Stage"],
          ["Acme", "Won, finally"],
        ],
      };
    return undefined;
  });
  assert.equal(await run("sheet", args([id], { range: "Deals!A1:B2" })), 'Name,Stage\nAcme,"Won, finally"');
  assert.equal(decodeURIComponent(calls[1]?.url.pathname ?? ""), `/v4/spreadsheets/${id}/values/Deals!A1:B2`);

  const rows = join(w.dir, "rows.csv");
  writeFileSync(rows, 'Total,=SUM(B2:B9)\nNote,"a, b"\n');
  assert.match(await run("sheet-write", args([id], { range: "Deals!A1", values: rows })), /wrote 4 cell/);
  const put = calls.at(-1);
  assert.equal(put?.url.searchParams.get("valueInputOption"), "USER_ENTERED", "formulas work");
  assert.deepEqual(json(put).values, [
    ["Total", "=SUM(B2:B9)"],
    ["Note", "a, b"],
  ]);
  assert.match(await run("sheet-append", args([id], { range: "Deals", values: rows })), /added 2 row\(s\) at Deals!A7:C8/);
  assert.equal(calls.at(-1)?.url.searchParams.get("insertDataOption"), "INSERT_ROWS");
});

test("a deck reads as text slide by slide, notes included, through radar google read", async () => {
  const id = "1DeckIdAbCdEfGhIjKlMnOpQrS";
  fakeGoogle((c) => {
    if (c.url.pathname === `/drive/v3/files/${id}`)
      return { ...file(id, "Board deck"), mimeType: "application/vnd.google-apps.presentation" };
    if (c.url.pathname === `/v1/presentations/${id}`)
      return {
        presentationId: id,
        title: "Board deck",
        slides: [
          {
            objectId: "s1",
            pageElements: [{ objectId: "t", shape: { text: { textElements: [{ textRun: { content: "Q4 results\n" } }] } } }],
            slideProperties: {
              notesPage: {
                notesProperties: { speakerNotesObjectId: "n1" },
                pageElements: [{ objectId: "n1", shape: { text: { textElements: [{ textRun: { content: "Lead with churn." } }] } } }],
              },
            },
          },
          { objectId: "s2", pageElements: [] },
        ],
      };
    return undefined;
  });
  const out = await run("read", args([id]));
  assert.match(out, /## Slide 1 \(s1\)\nQ4 results\n\nNotes: Lead with churn\./);
  assert.match(out, /## Slide 2 \(s2\)\n\(no text\)/);
});

test("free times are weekday working hours outside everyone's busy times", () => {
  const zone = Temporal.Now.timeZoneId();
  const at = (s: string) => Temporal.PlainDateTime.from(s).toZonedDateTime(zone).epochMilliseconds;
  // Friday 2026-12-04 from 8:00 to Monday 2026-12-07 11:00; busy 9:00–10:30 on Friday.
  const slots = freeSlots(
    [{ start: at("2026-12-04T09:00"), end: at("2026-12-04T10:30") }],
    at("2026-12-04T08:00"),
    at("2026-12-07T11:00"),
    60,
    20,
  );
  const shown = slots.map((t) =>
    Temporal.Instant.fromEpochMilliseconds(t).toZonedDateTimeISO(zone).toPlainDateTime().toString().slice(0, 16),
  );
  assert.equal(shown[0], "2026-12-04T10:30", "after the busy stretch");
  assert.ok(shown.includes("2026-12-04T15:30"), "back to back after it");
  assert.ok(!shown.some((s) => s.slice(11) > "16:00"), "none runs past 17:00");
  assert.ok(!shown.some((s) => s.startsWith("2026-12-05") || s.startsWith("2026-12-06")), "no weekend");
  assert.equal(shown.at(-1), "2026-12-07T10:00");
});

test("a share and an invitation email other people, so they wait for the person; an event with guests must be an invite", async () => {
  const id = "1DocIdAbCdEfGhIjKlMnOpQrSt";
  const calls = fakeGoogle((c) => (c.url.pathname === `/drive/v3/files/${id}` ? file(id, "Proposal") : undefined));
  const held = await run("share", args([id], { with: "dana@example.com", role: "commenter" }));
  assert.match(held, /Held for the person's OK: .*Proposal shared with dana@example\.com \(commenter\)/);
  assert.match(
    await run(
      "invite",
      args([], { with: "dana@example.com,lee@example.com", title: "Kickoff", start: "2026-12-08T15:00:00Z", minutes: "45" }),
    ),
    /Held for the person's OK: .*an invitation to dana@example\.com, lee@example\.com: Kickoff/,
  );
  assert.equal(waitingOutbox(w.db).length, 2);
  assert.ok(!calls.some((c) => c.url.pathname.endsWith("/permissions") || c.url.pathname.endsWith("/events")), "nothing sent yet");
  await assert.rejects(
    run("event", args([], { title: "Kickoff", start: "2026-12-08T15:00:00Z", with: "dana@example.com" })),
    /radar google invite/,
  );
  await assert.rejects(run("trash", args([id]), "coder"));
});

test("styling a letterhead: outline shows each element's index range, tables and headers; batch sends the API's own requests", async () => {
  const id = "1LetterIdAbCdEfGhIjKlMnOpQ";
  const run1 = (content: string, start: number, textStyle = {}) => ({
    startIndex: start,
    endIndex: start + content.length,
    textRun: { content, textStyle },
  });
  const calls = fakeGoogle((c) => {
    if (c.url.pathname === `/drive/v3/files/${id}`) return file(id, "Letter to Acme");
    if (c.url.pathname === `/v1/documents/${id}:batchUpdate`) return { replies: [{}, {}] };
    if (c.url.pathname === `/v1/documents/${id}`)
      return {
        documentId: id,
        title: "Letter to Acme",
        documentStyle: {
          pageSize: { width: { magnitude: 612 }, height: { magnitude: 792 } },
          marginTop: { magnitude: 72 },
          marginLeft: { magnitude: 72 },
        },
        headers: { "kix.h1": { content: [{ paragraph: { elements: [run1("Example Co.\n", 0)] } }] } },
        positionedObjects: { "kix.logo": {} },
        body: {
          content: [
            { startIndex: 0, endIndex: 1, sectionBreak: {} },
            {
              startIndex: 1,
              endIndex: 18,
              paragraph: {
                paragraphStyle: { namedStyleType: "NORMAL_TEXT", spaceBelow: { magnitude: 6 } },
                positionedObjectIds: ["kix.logo"],
                elements: [run1("Dear ", 1), run1("Dana Lee", 6, { bold: true }), run1(",\n", 14)],
              },
            },
            {
              startIndex: 18,
              endIndex: 40,
              table: {
                rows: 1,
                columns: 2,
                tableRows: [
                  {
                    tableCells: [
                      { content: [{ startIndex: 20, endIndex: 25, paragraph: { elements: [run1("Date\n", 20)] } }] },
                      { content: [] },
                    ],
                  },
                ],
              },
            },
          ],
        },
      };
    return undefined;
  });
  const out = await run("outline", args([id]));
  assert.match(out, /page 612×792pt, margins top 72 left 72/);
  assert.match(out, /header kix\.h1 \(segmentId for its requests\): Example Co\./);
  assert.match(out, /objects positioned: kix\.logo/);
  assert.match(out, /\[1-18\] NORMAL_TEXT, below 6pt, anchors kix\.logo: Dear Dana Lee,\n {4}\[6-14\] bold: Dana Lee/);
  assert.match(out, /\[18-40\] table 1×2\n {2}cell 1,1:\n {4}\[20-25\] : Date/);

  const reqs = join(w.dir, "reqs.json");
  const requests = [
    { updateTextStyle: { range: { startIndex: 6, endIndex: 14 }, textStyle: { bold: false }, fields: "bold" } },
    {
      updateParagraphStyle: {
        range: { startIndex: 1, endIndex: 18 },
        paragraphStyle: { spaceBelow: { magnitude: 12, unit: "PT" } },
        fields: "spaceBelow",
      },
    },
  ];
  writeFileSync(reqs, JSON.stringify({ requests }));
  assert.match(await run("batch", args([id], { requests: reqs })), /Letter to Acme: 2 requests applied/);
  assert.deepEqual(json(calls.at(-1)), { requests });
  writeFileSync(reqs, "not json");
  await assert.rejects(run("batch", args([id], { requests: reqs })), /--requests isn't JSON/);
  await assert.rejects(run("batch", args([id], { requests: reqs }), "researcher"));
});
