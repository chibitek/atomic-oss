// Account tools: the catalog's shape, argument validation, account choice,
// the internal route's per-bot allowlist, and requests built against
// recorded-shape Gmail / Graph responses (fetch is stubbed; nothing leaves
// the machine).
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { ACCOUNT_PROVIDER_IDS, OAUTH_PROVIDERS, isAccountToolFamily } from "../shared/oauth-providers.ts";
import type { StoredOAuthAccount } from "./oauth-account-vault.ts";
import { accountsInternalResponse, type AccountsManager } from "./oauth-account-internal.ts";
import {
  ACCOUNT_TOOLS,
  accountToolList,
  buildRawMessage,
  graphDateTime,
  isReadOnlyAccountTool,
  resolveAccount,
  runAccountTool,
  type AllowedAccount,
  type ToolContext,
} from "./oauth-account-tools.ts";
import { officeText } from "./office-text.ts";

const GOOGLE_ALL = Object.values(OAUTH_PROVIDERS.google.families) as string[];
const MS_ALL = ["Mail.ReadWrite", "Mail.Send", "Calendars.ReadWrite", "Files.Read.All"];

const work: AllowedAccount = { id: "google:1", provider: "google", email: "work@example.com", subject: "1", refreshToken: "r1", scopes: GOOGLE_ALL, addedAt: 1 };
const home: AllowedAccount = { id: "google:2", provider: "google", email: "home@example.com", subject: "2", refreshToken: "r2", scopes: GOOGLE_ALL, addedAt: 1 };
const outlook: AllowedAccount = { id: "microsoft:t.o", provider: "microsoft", email: "pat@contoso.com", subject: "o", tenant: "t", refreshToken: "r3", scopes: MS_ALL, addedAt: 1 };

type Route = (url: URL, init: RequestInit) => Response | undefined;
function stubFetch(routes: Route[]) {
  const requests: Array<{ url: URL; init: RequestInit; auth: string | null }> = [];
  const stub = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    requests.push({ url, init, auth: new Headers(init.headers).get("authorization") });
    for (const route of routes) {
      const response = route(url, init);
      if (response) return response;
    }
    return new Response(JSON.stringify({ error: { message: "unexpected request" } }), { status: 500 });
  }) as typeof fetch;
  return { stub, requests };
}
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

function context(allowed: AllowedAccount[], fetcher: typeof fetch, tokens: Record<string, string> = {}): ToolContext & { invalidated: string[] } {
  const invalidated: string[] = [];
  return {
    allowed,
    fetch: fetcher,
    invalidated,
    accessToken: async (id) => tokens[id] ?? `token-for-${id}`,
    invalidate: (id) => { invalidated.push(id); },
  };
}

describe("catalog", () => {
  it("has unique names, a provider family for every provider tool, and quiet reads only", () => {
    const names = ACCOUNT_TOOLS.map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
    for (const tool of ACCOUNT_TOOLS) {
      if (tool.provider) expect(isAccountToolFamily(tool.provider, tool.family)).toBe(true);
      expect((tool.inputSchema as { additionalProperties?: boolean }).additionalProperties).toBe(false);
    }
    const writes = ACCOUNT_TOOLS.filter((tool) => !isReadOnlyAccountTool(tool.name)).map((tool) => tool.name).sort();
    expect(writes).toEqual([
      "apple_calendar_create_event", "apple_calendar_update_event", "apple_reminders_create",
      "calendar_create_event", "calendar_delete_event", "calendar_update_event", "gmail_create_draft", "gmail_send_draft",
      "outlook_calendar_create_event", "outlook_calendar_delete_event", "outlook_calendar_update_event", "outlook_create_draft", "outlook_send_draft",
    ]);
    for (const name of ["gmail_send_draft", "outlook_send_draft", "calendar_create_event", "calendar_update_event", "outlook_calendar_update_event", "calendar_delete_event", "apple_calendar_update_event"]) {
      expect(ACCOUNT_TOOLS.find((tool) => tool.name === name)!.annotations.destructiveHint).toBe(true);
    }
  });

  it("lists only the providers a bot has accounts for", () => {
    const google = accountToolList(["google"]).map((tool) => tool.name);
    expect(google).toContain("gmail_search");
    expect(google).toContain("list_accounts");
    expect(google.some((name) => name.startsWith("outlook"))).toBe(false);
    expect(accountToolList([...ACCOUNT_PROVIDER_IDS])).toHaveLength(ACCOUNT_TOOLS.length);
  });
});

describe("choosing the account", () => {
  it("uses the only account of a provider when none is named", () => {
    expect(resolveAccount("google", [work, outlook], undefined).email).toBe("work@example.com");
  });

  it("asks for an account by email when there are several, naming them", () => {
    expect(() => resolveAccount("google", [work, home], undefined)).toThrow(/work@example.com, home@example.com/);
    expect(resolveAccount("google", [work, home], "HOME@example.com").id).toBe("google:2");
  });

  it("refuses an account the bot was not given", () => {
    expect(() => resolveAccount("google", [work], "home@example.com")).toThrow(/may not use home@example.com/);
    expect(() => resolveAccount("microsoft", [work], undefined)).toThrow(/no Microsoft account/);
  });
});

describe("argument validation", () => {
  const ctx = context([work], stubFetch([]).stub);
  it("rejects missing, extra and malformed arguments before any request", async () => {
    expect(await runAccountTool(ctx, "gmail_search", {})).toMatchObject({ isError: true, text: expect.stringContaining("q") });
    expect(await runAccountTool(ctx, "gmail_search", { q: "x", extra: 1 })).toMatchObject({ isError: true });
    expect(await runAccountTool(ctx, "gmail_search", { q: "x", max: 500 })).toMatchObject({ isError: true });
    expect(await runAccountTool(ctx, "gmail_create_draft", { to: "not-an-address", subject: "s", body: "b" })).toMatchObject({ isError: true, text: expect.stringContaining("not an email address") });
    expect(await runAccountTool(ctx, "gmail_create_draft", { to: "a@b.co", subject: "one\r\nBcc: evil@x.co", body: "b" })).toMatchObject({ isError: true });
    expect(await runAccountTool(ctx, "calendar_list_events", { timeMin: "tomorrow", timeMax: "2026-10-01T00:00:00Z" })).toMatchObject({ isError: true });
    expect(await runAccountTool(ctx, "gmail_read", { id: "../../drafts" })).toMatchObject({ isError: true });
    expect(await runAccountTool(ctx, "nope", {})).toMatchObject({ isError: true, text: "Unknown tool: nope" });
  });

  it("explains a permission the person did not grant", async () => {
    const gmailOnly = { ...work, scopes: [OAUTH_PROVIDERS.google.families.gmail!] };
    const result = await runAccountTool(context([gmailOnly], stubFetch([]).stub), "drive_search", { q: "plan" });
    expect(result).toMatchObject({ isError: true, text: expect.stringContaining("Google Drive is not turned on for work@example.com") });
  });

  it("needs the compose permission to draft, and reading mail alone does not grant it", async () => {
    const readOnly = { ...work, scopes: [OAUTH_PROVIDERS.google.families.gmail!] };
    const result = await runAccountTool(context([readOnly], stubFetch([]).stub), "gmail_create_draft", { to: "a@b.co", subject: "s", body: "b" });
    expect(result).toMatchObject({ isError: true, text: expect.stringContaining("Gmail drafts and sending is not turned on") });
  });

  it("keeps an account connected with the old broad gmail.modify scope working", async () => {
    const legacy = { ...work, scopes: ["openid", "https://www.googleapis.com/auth/gmail.modify"] };
    const { stub } = stubFetch([(url) => url.pathname === "/gmail/v1/users/me/drafts" ? ok({ id: "d1", message: { id: "m1" } }) : undefined]);
    const result = await runAccountTool(context([legacy], stub), "gmail_create_draft", { to: "a@b.co", subject: "s", body: "b" });
    expect(result.isError).toBe(false);
  });
});

describe("Google requests", () => {
  it("searches Gmail and reads message metadata with the account's own token", async () => {
    const { stub, requests } = stubFetch([
      (url) => url.pathname === "/gmail/v1/users/me/messages" ? ok({ messages: [{ id: "18c1", threadId: "18c1" }], resultSizeEstimate: 1 }) : undefined,
      (url) => url.pathname === "/gmail/v1/users/me/messages/18c1" ? ok({
        id: "18c1", threadId: "18c1", labelIds: ["INBOX", "UNREAD"], snippet: "Quarterly numbers attached",
        payload: { headers: [{ name: "From", value: "Alex <alex@example.com>" }, { name: "Subject", value: "Q3" }, { name: "Date", value: "Mon, 28 Sep 2026 09:00:00 -0700" }] },
      }) : undefined,
    ]);
    const result = await runAccountTool(context([work, home], stub), "gmail_search", { account: "home@example.com", q: "from:alex", max: 5 });
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.text)).toMatchObject({ account: "home@example.com", messages: [{ id: "18c1", from: "Alex <alex@example.com>", subject: "Q3", unread: true }] });
    expect(requests[0]!.url.searchParams.get("q")).toBe("from:alex");
    expect(requests[0]!.url.searchParams.get("maxResults")).toBe("5");
    expect(requests.every((request) => request.auth === "Bearer token-for-google:2")).toBe(true);
  });

  it("reads the plain-text part of a multipart message", async () => {
    const text = Buffer.from("Hello Pat,\nSee you soon.").toString("base64url");
    const { stub } = stubFetch([(url) => url.pathname.endsWith("/messages/abc") ? ok({
      id: "abc", payload: { mimeType: "multipart/mixed", headers: [{ name: "Subject", value: "Hi" }], parts: [
        { mimeType: "multipart/alternative", parts: [{ mimeType: "text/plain", body: { data: text } }, { mimeType: "text/html", body: { data: Buffer.from("<p>x</p>").toString("base64url") } }] },
        { mimeType: "application/pdf", filename: "deck.pdf", body: { attachmentId: "att1", size: 10 } },
      ] },
    }) : undefined]);
    const result = JSON.parse((await runAccountTool(context([work], stub), "gmail_read", { id: "abc" })).text);
    expect(result).toMatchObject({ subject: "Hi", body: "Hello Pat,\nSee you soon.", attachments: ["deck.pdf"] });
  });

  it("creates a draft as an RFC 5322 raw message", async () => {
    const { stub, requests } = stubFetch([(url, init) => url.pathname.endsWith("/drafts") && init.method === "POST" ? ok({ id: "r-77", message: { id: "m1" } }) : undefined]);
    const result = await runAccountTool(context([work], stub), "gmail_create_draft", { to: ["a@example.com", "b@example.com"], cc: "c@example.com", subject: "Café plans", body: "Lunch Friday?" });
    expect(JSON.parse(result.text)).toMatchObject({ draftId: "r-77", note: "Draft saved. Nothing was sent." });
    const raw = JSON.parse(String(requests[0]!.init.body)).message.raw as string;
    const decoded = Buffer.from(raw, "base64url").toString("utf8");
    expect(decoded).toContain("To: a@example.com, b@example.com\r\nCc: c@example.com\r\n");
    expect(decoded).toContain(`Subject: =?UTF-8?B?${Buffer.from("Café plans").toString("base64")}?=`);
    expect(decoded.split("\r\n\r\n")[1]!.replace(/\r\n/g, "")).toBe(Buffer.from("Lunch Friday?").toString("base64"));
    expect(buildRawMessage({ to: ["a@b.co"], cc: [], subject: "x", body: "y" })).not.toMatch(/[+/=]/);
  });

  it("invites attendees only when there are attendees, and needs a zone for local times", async () => {
    const { stub, requests } = stubFetch([(url, init) => init.method === "POST" && url.pathname.endsWith("/events") ? ok({ id: "ev1", summary: "Sync", start: { dateTime: "2026-10-01T15:00:00-07:00" }, end: { dateTime: "2026-10-01T15:30:00-07:00" } }) : undefined]);
    const ctx = context([work], stub);
    expect(await runAccountTool(ctx, "calendar_create_event", { summary: "Sync", start: "2026-10-01T15:00:00", end: "2026-10-01T15:30:00" })).toMatchObject({ isError: true, text: expect.stringContaining("timeZone") });
    await runAccountTool(ctx, "calendar_create_event", { summary: "Sync", start: "2026-10-01T15:00:00-07:00", end: "2026-10-01T15:30:00-07:00", attendees: ["alex@example.com"] });
    expect(requests.at(-1)!.url.searchParams.get("sendUpdates")).toBe("all");
    expect(JSON.parse(String(requests.at(-1)!.init.body))).toMatchObject({ attendees: [{ email: "alex@example.com" }] });
    await runAccountTool(ctx, "calendar_create_event", { summary: "Focus", start: "2026-10-02", end: "2026-10-03" });
    expect(requests.at(-1)!.url.searchParams.get("sendUpdates")).toBe("none");
    expect(JSON.parse(String(requests.at(-1)!.init.body))).toMatchObject({ start: { date: "2026-10-02" }, end: { date: "2026-10-03" } });
  });

  it("exports a Google Doc as text and returns only details for a binary file", async () => {
    const { stub } = stubFetch([
      (url) => url.pathname === "/drive/v3/files/doc1" && !url.searchParams.has("alt") ? ok({ id: "doc1", name: "Plan", mimeType: "application/vnd.google-apps.document", webViewLink: "https://docs.google.com/d/doc1" }) : undefined,
      (url) => url.pathname === "/drive/v3/files/doc1/export" ? new Response("The plan is simple.") : undefined,
      (url) => url.pathname === "/drive/v3/files/img1" ? ok({ id: "img1", name: "photo.jpg", mimeType: "image/jpeg", size: "2048" }) : undefined,
    ]);
    const ctx = context([work], stub);
    expect(JSON.parse((await runAccountTool(ctx, "drive_read", { fileId: "doc1" })).text)).toMatchObject({ name: "Plan", text: "The plan is simple." });
    expect(JSON.parse((await runAccountTool(ctx, "drive_read", { fileId: "img1" })).text)).toMatchObject({ name: "photo.jpg", note: expect.stringContaining("cannot be read") });
  });

  it("refreshes once when the provider says the token expired", async () => {
    let calls = 0;
    const { stub } = stubFetch([(url) => {
      if (url.pathname !== "/drive/v3/files") return undefined;
      calls += 1;
      return calls === 1 ? new Response("{}", { status: 401 }) : ok({ files: [] });
    }]);
    const ctx = context([work], stub);
    expect(await runAccountTool(ctx, "drive_search", { q: "it's" })).toMatchObject({ isError: false });
    expect(ctx.invalidated).toEqual(["google:1"]);
    expect(calls).toBe(2);
  });
});

describe("Microsoft requests", () => {
  it("searches Outlook with a quoted $search and reads plain text", async () => {
    const { stub, requests } = stubFetch([
      (url) => url.pathname === "/v1.0/me/messages" ? ok({ value: [{ id: "AAMk=", subject: "Invoice", from: { emailAddress: { name: "Billing", address: "billing@contoso.com" } }, receivedDateTime: "2026-09-27T16:00:00Z", bodyPreview: "Attached", isRead: false }] }) : undefined,
      (url) => decodeURIComponent(url.pathname) === "/v1.0/me/messages/AAMk=" ? ok({ id: "AAMk=", subject: "Invoice", body: { contentType: "text", content: "Total due: $40" } }) : undefined,
    ]);
    const ctx = context([outlook], stub);
    const search = JSON.parse((await runAccountTool(ctx, "outlook_search", { q: 'invoice "march"' })).text);
    expect(search.messages[0]).toMatchObject({ from: "Billing <billing@contoso.com>", unread: true });
    expect(requests[0]!.url.searchParams.get("$search")).toBe('"invoice  march "');
    const read = JSON.parse((await runAccountTool(ctx, "outlook_read", { id: "AAMk=" })).text);
    expect(read.body).toBe("Total due: $40");
    expect(new Headers(requests[1]!.init.headers).get("prefer")).toBe('outlook.body-content-type="text"');
  });

  it("creates a draft, then sends it by id", async () => {
    const { stub, requests } = stubFetch([
      (url, init) => url.pathname === "/v1.0/me/messages" && init.method === "POST" ? ok({ id: "draft-1" }) : undefined,
      (url, init) => url.pathname === "/v1.0/me/messages/draft-1/send" && init.method === "POST" ? new Response(null, { status: 202 }) : undefined,
      (url) => url.pathname === "/v1.0/me/messages/draft-1" ? ok({ subject: "Hi", body: { contentType: "text", content: "Text" }, toRecipients: [{ emailAddress: { address: "a@contoso.com" } }] }) : undefined,
    ]);
    const ctx = { ...context([outlook], stub), approveSend: async () => "allow" as const }; // the send card: server/send-gate.test.ts
    expect(JSON.parse((await runAccountTool(ctx, "outlook_create_draft", { to: "a@contoso.com", subject: "Hi", body: "Text" })).text)).toMatchObject({ draftId: "draft-1" });
    expect(JSON.parse(String(requests[0]!.init.body))).toEqual({ subject: "Hi", body: { contentType: "Text", content: "Text" }, toRecipients: [{ emailAddress: { address: "a@contoso.com" } }] });
    expect(JSON.parse((await runAccountTool(ctx, "outlook_send_draft", { draftId: "draft-1" })).text)).toMatchObject({ sent: true });
  });

  it("converts an offset time to UTC wall-clock time for Graph", () => {
    expect(graphDateTime("2026-10-01T15:00:00-07:00", undefined, "start")).toEqual({ dateTime: "2026-10-01T22:00:00", timeZone: "UTC", allDay: false });
    expect(graphDateTime("2026-10-01T15:00:00", "Pacific Standard Time", "start")).toEqual({ dateTime: "2026-10-01T15:00:00", timeZone: "Pacific Standard Time", allDay: false });
    expect(graphDateTime("2026-10-01", undefined, "start")).toEqual({ dateTime: "2026-10-01T00:00:00", timeZone: "UTC", allDay: true });
    expect(() => graphDateTime("2026-10-01T15:00:00", undefined, "start")).toThrow(/timeZone/);
  });

  it("reads a small Word file from OneDrive as text", async () => {
    const docx = zip({ "word/document.xml": '<w:document><w:body><w:p><w:r><w:t>Hello</w:t></w:r><w:r><w:t xml:space="preserve"> world &amp; team</w:t></w:r></w:p><w:p><w:r><w:t>Line two</w:t></w:r></w:p></w:body></w:document>' });
    const { stub } = stubFetch([
      (url) => url.pathname === "/v1.0/me/drive/items/F1" ? ok({ id: "F1", name: "Notes.docx", size: docx.length, file: { mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" } }) : undefined,
      (url) => url.pathname === "/v1.0/me/drive/items/F1/content" ? new Response(new Uint8Array(docx)) : undefined,
    ]);
    const result = JSON.parse((await runAccountTool(context([outlook], stub), "onedrive_read", { fileId: "F1" })).text);
    expect(result.text).toBe("Hello world & team\nLine two");
  });
});

describe("changing calendar events", () => {
  const body = (init: RequestInit) => JSON.parse(String(init.body));

  /** A recurring Google series that a "this and following" edit already
   * split once, so its occurrences point at the _R master. */
  function googleSeries() {
    const masterId = "ev1_R20261105T150000";
    const master: Record<string, unknown> = {
      id: masterId,
      summary: "Weekly sync",
      description: "Old notes",
      start: { dateTime: "2026-11-05T10:00:00-05:00", timeZone: "America/New_York" },
      end: { dateTime: "2026-11-05T10:30:00-05:00", timeZone: "America/New_York" },
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=TH"],
      attendees: [
        { email: "pat@example.com", responseStatus: "accepted" },
        { email: "alex@example.com", responseStatus: "needsAction" },
        { email: "room-4@resource.example.com", resource: true, responseStatus: "accepted" },
      ],
    };
    const occurrence = (date: string) => ({
      ...master,
      id: `${masterId}_${date.replaceAll("-", "")}T150000Z`,
      recurringEventId: masterId,
      recurrence: undefined,
      originalStartTime: { dateTime: `${date}T10:00:00-05:00`, timeZone: "America/New_York" },
      start: { dateTime: `${date}T10:00:00-05:00`, timeZone: "America/New_York" },
      end: { dateTime: `${date}T10:30:00-05:00`, timeZone: "America/New_York" },
    });
    const { stub, requests } = stubFetch([
      (url, init) => {
        const match = /^\/calendar\/v3\/calendars\/primary\/events(?:\/(.+))?$/.exec(decodeURIComponent(url.pathname));
        if (!match) return undefined;
        const id = match[1];
        if (init.method === "POST") return ok({ id: "ev2", ...body(init) });
        if (id === masterId && init.method === "PATCH") {
          Object.assign(master, body(init));
          return ok(master);
        }
        if (id === masterId && init.method === "DELETE") return new Response(null, { status: 204 });
        if (id === masterId) return ok(master);
        const date = /_(\d{4})(\d{2})(\d{2})T/.exec(id ?? "");
        if (!date) return undefined;
        if (init.method === "PATCH") return ok({ ...occurrence(`${date[1]}-${date[2]}-${date[3]}`), ...body(init) });
        if (init.method === "DELETE") return new Response(null, { status: 204 });
        return ok(occurrence(`${date[1]}-${date[2]}-${date[3]}`));
      },
    ]);
    return { ctx: context([work], stub), requests, master, masterId };
  }

  it("changes guests and the description of a whole Google series from one occurrence id, then reads it back", async () => {
    const { ctx, requests, masterId } = googleSeries();
    const result = await runAccountTool(ctx, "calendar_update_event", {
      id: `${masterId}_20261112T150000Z`, scope: "series", notify: "all",
      removeAttendees: ["alex@example.com"], addAttendees: ["sam@example.com"], description: "New agenda",
    });
    expect(result.isError).toBe(false);
    const patch = requests.find((request) => request.init.method === "PATCH")!;
    expect(decodeURIComponent(patch.url.pathname)).toBe(`/calendar/v3/calendars/primary/events/${masterId}`);
    expect(patch.url.searchParams.get("sendUpdates")).toBe("all");
    expect(body(patch.init)).toEqual({
      description: "New agenda",
      attendees: [
        { email: "pat@example.com", responseStatus: "accepted" },
        { email: "sam@example.com" },
        { email: "room-4@resource.example.com", resource: true, responseStatus: "accepted" },
      ],
    });
    const next = JSON.parse((await runAccountTool(ctx, "calendar_get_event", { id: `${masterId}_20261119T150000Z` })).text).event;
    expect(next).toMatchObject({ recurringEventId: masterId, description: "New agenda" });
    expect(next.attendees).toEqual(["pat@example.com (accepted)", "sam@example.com", "room-4@resource.example.com (room) (accepted)"]);
  });

  it("changes one occurrence only, with the notification the caller chose", async () => {
    const { ctx, requests, masterId } = googleSeries();
    const id = `${masterId}_20261112T150000Z`;
    await runAccountTool(ctx, "calendar_update_event", { id, notify: "none", summary: "Moved sync", start: "2026-11-12T11:00:00-05:00", end: "2026-11-12T11:30:00-05:00" });
    const patch = requests.at(-1)!;
    expect(decodeURIComponent(patch.url.pathname)).toContain(id);
    expect(patch.url.searchParams.get("sendUpdates")).toBe("none");
    expect(body(patch.init)).toEqual({ summary: "Moved sync", start: { dateTime: "2026-11-12T11:00:00-05:00" }, end: { dateTime: "2026-11-12T11:30:00-05:00" } });
    await runAccountTool(ctx, "calendar_update_event", { id, notify: "externalOnly", room: "room-9@resource.example.com" });
    expect(requests.at(-1)!.url.searchParams.get("sendUpdates")).toBe("externalOnly");
    expect(body(requests.at(-1)!.init).attendees.at(-1)).toEqual({ email: "room-9@resource.example.com", resource: true });
  });

  it("refuses unclear or empty changes before writing anything", async () => {
    const { ctx, requests, masterId } = googleSeries();
    const id = `${masterId}_20261112T150000Z`;
    expect(await runAccountTool(ctx, "calendar_update_event", { id, summary: "x" })).toMatchObject({ isError: true, text: expect.stringContaining("notify") });
    expect(await runAccountTool(ctx, "calendar_update_event", { id, notify: "some", summary: "x" })).toMatchObject({ isError: true });
    expect(await runAccountTool(ctx, "calendar_update_event", { id, notify: "all" })).toMatchObject({ isError: true, text: expect.stringContaining("Nothing to change") });
    expect(await runAccountTool(ctx, "calendar_update_event", { id, notify: "all", removeAttendees: ["nobody@example.com"] })).toMatchObject({ isError: true, text: expect.stringContaining("not a guest") });
    expect(await runAccountTool(ctx, "calendar_update_event", { id, notify: "all", attendees: ["a@example.com"], addAttendees: ["b@example.com"] })).toMatchObject({ isError: true, text: expect.stringContaining("not both") });
    expect(await runAccountTool(ctx, "calendar_update_event", { id: masterId, notify: "all", summary: "x" })).toMatchObject({ isError: true, text: expect.stringContaining("whole series") });
    expect(requests.some((request) => request.init.method && request.init.method !== "GET")).toBe(false);
  });

  it("moves a whole series by as far as the named occurrence moves", async () => {
    const { ctx, requests } = googleSeries();
    await runAccountTool(ctx, "calendar_update_event", { id: "ev1_R20261105T150000_20261112T150000Z", scope: "series", notify: "all", start: "2026-11-12T14:00:00-05:00", end: "2026-11-12T15:00:00-05:00" });
    expect(body(requests.at(-1)!.init)).toEqual({
      start: { dateTime: "2026-11-05T19:00:00.000Z", timeZone: "America/New_York" },
      end: { dateTime: "2026-11-05T20:00:00.000Z", timeZone: "America/New_York" },
    });
  });

  it("splits a Google series for this and following: new series first, then the old one ends", async () => {
    const { ctx, requests, master, masterId } = googleSeries();
    const result = JSON.parse((await runAccountTool(ctx, "calendar_update_event", { id: `${masterId}_20261112T150000Z`, scope: "following", notify: "all", addAttendees: ["sam@example.com"] })).text);
    expect(result).toMatchObject({ scope: "following", endedSeries: masterId, updated: { id: "ev2" } });
    const writes = requests.filter((request) => request.init.method === "POST" || request.init.method === "PATCH");
    expect(writes.map((request) => request.init.method)).toEqual(["POST", "PATCH"]);
    expect(body(writes[0]!.init)).toMatchObject({ summary: "Weekly sync", recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=TH"], start: { dateTime: "2026-11-12T10:00:00-05:00" } });
    expect(body(writes[0]!.init).attendees.map((guest: { email: string }) => guest.email)).toContain("sam@example.com");
    expect(body(writes[0]!.init).id).toBeUndefined();
    expect(master.recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=TH;UNTIL=20261112T145959Z"]);
    master.recurrence = ["RRULE:FREQ=WEEKLY;COUNT=10"];
    expect(await runAccountTool(ctx, "calendar_update_event", { id: `${masterId}_20261119T150000Z`, scope: "following", notify: "all", summary: "x" })).toMatchObject({ isError: true, text: expect.stringContaining("set number of times") });
  });

  it("treats this and following from the first occurrence as the whole series", async () => {
    const { ctx, requests, masterId } = googleSeries();
    await runAccountTool(ctx, "calendar_update_event", { id: `${masterId}_20261105T150000Z`, scope: "following", notify: "none", summary: "Renamed" });
    expect(requests.filter((request) => request.init.method === "POST")).toHaveLength(0);
    expect(decodeURIComponent(requests.at(-1)!.url.pathname)).toMatch(new RegExp(`${masterId}$`));
  });

  it("cancels one occurrence, this and following, or the series", async () => {
    const { ctx, requests, master, masterId } = googleSeries();
    await runAccountTool(ctx, "calendar_delete_event", { id: `${masterId}_20261112T150000Z`, notify: "all" });
    expect(requests.at(-1)!.init.method).toBe("DELETE");
    expect(decodeURIComponent(requests.at(-1)!.url.pathname)).toContain("_20261112T150000Z");
    await runAccountTool(ctx, "calendar_delete_event", { id: `${masterId}_20261112T150000Z`, scope: "following", notify: "none" });
    expect(master.recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=TH;UNTIL=20261112T145959Z"]);
    await runAccountTool(ctx, "calendar_delete_event", { id: `${masterId}_20261112T150000Z`, scope: "series", notify: "externalOnly" });
    expect(requests.at(-1)!.init.method).toBe("DELETE");
    expect(decodeURIComponent(requests.at(-1)!.url.pathname)).toMatch(new RegExp(`${masterId}$`));
    expect(requests.at(-1)!.url.searchParams.get("sendUpdates")).toBe("externalOnly");
  });

  /** An Outlook weekly series and its occurrences. */
  function outlookSeries() {
    const master: Record<string, unknown> = {
      id: "master1",
      type: "seriesMaster",
      subject: "Weekly sync",
      originalStartTimeZone: "Eastern Standard Time",
      start: { dateTime: "2026-11-05T15:00:00.0000000", timeZone: "UTC" },
      end: { dateTime: "2026-11-05T15:30:00.0000000", timeZone: "UTC" },
      body: { contentType: "html", content: "<p>Old notes</p>" },
      attendees: [
        { emailAddress: { address: "pat@contoso.com", name: "Pat" }, type: "required", status: { response: "accepted" } },
        { emailAddress: { address: "alex@contoso.com" }, type: "required", status: { response: "none" } },
      ],
      recurrence: { pattern: { type: "weekly", interval: 1, daysOfWeek: ["thursday"] }, range: { type: "noEnd", startDate: "2026-11-05", recurrenceTimeZone: "Eastern Standard Time" } },
    };
    const occurrence = (id: string, utc: string, local: string, zone: string) => ({
      id, type: "occurrence", seriesMasterId: "master1", subject: master.subject,
      start: { dateTime: zone === "UTC" ? utc : local, timeZone: zone }, end: { dateTime: zone === "UTC" ? utc : local, timeZone: zone },
      attendees: master.attendees, body: { contentType: "text", content: "Old notes" },
    });
    const { stub, requests } = stubFetch([(url, init) => {
      const match = /^\/v1\.0\/me\/events(?:\/(.+))?$/.exec(decodeURIComponent(url.pathname));
      if (!match) return undefined;
      const zone = /outlook\.timezone="([^"]+)"/.exec(new Headers(init.headers).get("prefer") ?? "")?.[1] ?? "UTC";
      if (init.method === "POST") return ok({ id: "new1", ...body(init) });
      if (init.method === "DELETE") return new Response(null, { status: 204 });
      if (match[1] === "master1") {
        if (init.method === "PATCH") Object.assign(master, body(init));
        return ok(master);
      }
      if (match[1] === "occ2") return ok(occurrence("occ2", "2026-11-12T15:00:00.0000000", "2026-11-12T10:00:00.0000000", zone));
      return undefined;
    }]);
    return { ctx: context([outlook], stub), requests, master };
  }

  it("changes guests and the description of a whole Outlook series from one occurrence id", async () => {
    const { ctx, requests, master } = outlookSeries();
    expect(await runAccountTool(ctx, "outlook_calendar_update_event", { id: "occ2", scope: "series", notify: "none", summary: "x" })).toMatchObject({ isError: true });
    const result = await runAccountTool(ctx, "outlook_calendar_update_event", {
      id: "occ2", scope: "series", notify: "all", removeAttendees: ["alex@contoso.com"], addAttendees: ["sam@contoso.com"], description: "New agenda",
    });
    expect(result.isError).toBe(false);
    const patch = requests.find((request) => request.init.method === "PATCH")!;
    expect(decodeURIComponent(patch.url.pathname)).toBe("/v1.0/me/events/master1");
    expect(body(patch.init)).toEqual({
      body: { contentType: "Text", content: "New agenda" },
      attendees: [{ emailAddress: { address: "pat@contoso.com" }, type: "required" }, { emailAddress: { address: "sam@contoso.com" }, type: "required" }],
    });
    expect(master.body).toEqual({ contentType: "Text", content: "New agenda" });
    const read = JSON.parse((await runAccountTool(ctx, "outlook_calendar_get_event", { id: "occ2" })).text).event;
    expect(read).toMatchObject({ seriesMasterId: "master1", type: "occurrence" });
  });

  it("splits an Outlook series for this and following on the occurrence's local day", async () => {
    const { ctx, requests, master } = outlookSeries();
    await runAccountTool(ctx, "outlook_calendar_update_event", { id: "occ2", scope: "following", notify: "all", summary: "New sync" });
    const writes = requests.filter((request) => request.init.method === "POST" || request.init.method === "PATCH");
    expect(writes.map((request) => request.init.method)).toEqual(["POST", "PATCH"]);
    expect(body(writes[0]!.init)).toMatchObject({
      subject: "New sync",
      body: { contentType: "html", content: "<p>Old notes</p>" },
      start: { dateTime: "2026-11-12T10:00:00.0000000", timeZone: "Eastern Standard Time" },
      recurrence: { range: { type: "noEnd", startDate: "2026-11-12" } },
    });
    expect(master.recurrence).toMatchObject({ range: { type: "endDate", startDate: "2026-11-05", endDate: "2026-11-11" } });
  });

  it("moves a whole Outlook series in its own time zone", async () => {
    const { ctx, requests } = outlookSeries();
    await runAccountTool(ctx, "outlook_calendar_update_event", { id: "occ2", scope: "series", notify: "all", start: "2026-11-12T11:00:00-05:00", end: "2026-11-12T12:00:00-05:00" });
    // master1 answers every zone with the same UTC times, so the shift reads 15:00 + 1h.
    expect(body(requests.at(-1)!.init)).toEqual({
      start: { dateTime: "2026-11-05T16:00:00", timeZone: "Eastern Standard Time" },
      end: { dateTime: "2026-11-05T17:00:00", timeZone: "Eastern Standard Time" },
    });
  });

  it("cancels an Outlook occurrence or the whole series", async () => {
    const { ctx, requests } = outlookSeries();
    await runAccountTool(ctx, "outlook_calendar_delete_event", { id: "occ2", notify: "all" });
    expect(decodeURIComponent(requests.at(-1)!.url.pathname)).toBe("/v1.0/me/events/occ2");
    await runAccountTool(ctx, "outlook_calendar_delete_event", { id: "occ2", scope: "series", notify: "all" });
    expect(requests.at(-1)!.init.method).toBe("DELETE");
    expect(decodeURIComponent(requests.at(-1)!.url.pathname)).toBe("/v1.0/me/events/master1");
  });
});

/** A minimal deflate zip, the way Office writes one. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content);
    const data = deflateRawSync(raw);
    const nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

describe("office text", () => {
  it("reads slides in order and spreadsheet cells, and gives up on non-zips", () => {
    const pptx = zip({
      "ppt/slides/slide10.xml": "<p:sld><a:p><a:r><a:t>Ten</a:t></a:r></a:p></p:sld>",
      "ppt/slides/slide2.xml": "<p:sld><a:p><a:r><a:t>Two</a:t></a:r></a:p></p:sld>",
    });
    expect(officeText("pptx", pptx)).toBe("Slide 2\nTwo\n\nSlide 10\nTen");
    const xlsx = zip({
      "xl/sharedStrings.xml": "<sst><si><t>Name</t></si><si><t>Pat</t></si></sst>",
      "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>42</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c></row></sheetData></worksheet>',
    });
    expect(officeText("xlsx", xlsx)).toBe("Sheet 1\nName\t42\nPat");
    expect(officeText("docx", Buffer.from("not a zip"))).toBeNull();
  });
});

describe("internal route allowlist", () => {
  const connected: Record<string, AllowedAccount> = { [work.id]: work, [home.id]: home, [outlook.id]: outlook };
  const accounts: AccountsManager = {
    account: (id) => (Object.hasOwn(connected, id) ? structuredClone(connected[id]!) : null),
    accessToken: async (id) => `token-for-${id}`,
    invalidate: () => {},
  };
  const call = (bot: { accounts?: string[] }, body: unknown, fetcher?: typeof fetch) =>
    accountsInternalResponse({ method: "POST", path: "/api/internal/accounts/call", body, bot, accounts, ...(fetcher ? { fetch: fetcher } : {}) });

  it("gives an ungranted bot only status and refuses data calls", async () => {
    expect(await accountsInternalResponse({ method: "GET", path: "/api/internal/accounts/tools", bot: {}, accounts })).toEqual({ status: 200, body: { tools: accountToolList([]) } });
    expect(await call({}, { name: "gmail_search", arguments: { q: "x" } })).toMatchObject({ status: 403 });
    const status = await call({}, { name: "list_accounts" });
    expect(JSON.parse(String(status!.body.text))).toEqual({ accounts: [], guidance: expect.stringContaining("Settings → Accounts") });
    expect(String(status!.body.text)).toContain("works in every bot by default");
    expect(String(status!.body.text)).not.toContain(work.email);
  });

  it("answers 403 for a connected account the bot was not given", async () => {
    const response = await call({ accounts: [work.id] }, { name: "gmail_search", arguments: { account: "home@example.com", q: "x" } });
    expect(response).toMatchObject({ status: 403, body: { error: expect.stringContaining("may not use home@example.com") } });
    expect(JSON.stringify(response)).not.toContain("r2");
  });

  it("answers 403 for a provider the bot has no account of", async () => {
    expect(await call({ accounts: [work.id] }, { name: "outlook_search", arguments: { q: "x" } })).toMatchObject({ status: 403 });
  });

  it("ignores ids of accounts that are no longer connected", async () => {
    const tools = await accountsInternalResponse({ method: "GET", path: "/api/internal/accounts/tools", bot: { accounts: ["google:gone"] }, accounts });
    expect(tools).toEqual({ status: 200, body: { tools: accountToolList([]) } });
  });

  it("gives a Channel that shares only free/busy the times, never the events", async () => {
    const { stub } = stubFetch([(url) => url.pathname.endsWith("/calendars/primary/events") ? ok({ timeZone: "America/New_York", items: [{ id: "e1", summary: "Board review", location: "HQ", start: { dateTime: "2026-12-28T10:00:00-05:00" }, end: { dateTime: "2026-12-28T11:00:00-05:00" }, attendees: [{ email: "dana@example.com" }] }] }) : undefined]);
    const shared = { accounts, bot: { accounts: [work.id] }, calendarTimesOnly: true, fetch: stub };
    const listed = await accountsInternalResponse({ method: "GET", path: "/api/internal/accounts/tools", ...shared });
    expect((listed!.body.tools as { name: string }[]).map((tool) => tool.name)).toEqual(["calendar_list_events"]);
    const post = (name: string, args: unknown) => accountsInternalResponse({ method: "POST", path: "/api/internal/accounts/call", body: { name, arguments: args }, ...shared });
    const answer = await post("calendar_list_events", { timeMin: "2026-12-28T00:00:00Z", timeMax: "2026-12-29T00:00:00Z" });
    expect(JSON.parse(String(answer!.body.text))).toEqual({ account: work.email, timeZone: "America/New_York", busy: [{ start: "2026-12-28T10:00:00-05:00", end: "2026-12-28T11:00:00-05:00" }] });
    expect(await post("calendar_get_event", { id: "e1" })).toMatchObject({ status: 403 });
    expect(await post("gmail_search", { q: "x" })).toMatchObject({ status: 403 });
  });

  it("runs an allowed call with that account's token only", async () => {
    const { stub, requests } = stubFetch([(url) => url.pathname === "/gmail/v1/users/me/messages" ? ok({}) : undefined]);
    const response = await call({ accounts: [work.id, outlook.id] }, { name: "gmail_search", arguments: { q: "x" } }, stub);
    expect(response).toMatchObject({ status: 200, body: { isError: false } });
    expect(requests[0]!.auth).toBe("Bearer token-for-google:1");
    const listed = await call({ accounts: [work.id, outlook.id] }, { name: "list_accounts" });
    expect(JSON.parse(String(listed!.body.text)).accounts.map((a: { email: string }) => a.email)).toEqual(["work@example.com", "pat@contoso.com"]);
    expect(String(listed!.body.text)).not.toMatch(/r1|r3|token/);
  });

  it("rejects a malformed call body", async () => {
    expect(await call({ accounts: [work.id] }, { tool: "gmail_search" })).toMatchObject({ status: 400 });
  });
});

// Keep the fixture accounts honest against the stored shape.
const _shape: StoredOAuthAccount = work;
void _shape;


describe("permission status matches tool gating", () => {
  it("reports missing scopes without a provider request and re-reads current grants", async () => {
    const account = { ...work, scopes: ["openid", "email", "profile"] };
    const { stub, requests } = stubFetch([]);
    const ctx = context([account], stub);
    const before = JSON.parse((await runAccountTool(ctx, "list_accounts", {})).text);
    expect(before.accounts[0]).toMatchObject({ id: work.id, missing: ["gmail", "gmailSend", "calendar", "drive"] });
    expect(await runAccountTool(ctx, "gmail_search", { q: "x" })).toMatchObject({ isError: true, text: expect.stringContaining("not turned on") });
    expect(requests).toHaveLength(0);
    account.scopes = ["https://mail.google.com/"];
    const after = JSON.parse((await runAccountTool(ctx, "list_accounts", {})).text);
    expect(after.accounts[0].missing).toEqual(["calendar", "drive"]);
  });
});

describe("list_accounts says how to fix an account that cannot be used", () => {
  it("names the Settings button for a Google account missing features, a signed-out account, and a Microsoft account that unticked one", async () => {
    const google = { ...work, scopes: ["openid", "email", "profile"] };
    const one = { ...work, id: "google:2", email: "one@example.com", scopes: ["openid", "email", "profile", "https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose", "https://www.googleapis.com/auth/drive.readonly"] };
    const signedOut = { ...home, id: "google:3", email: "gone@example.com", status: "reauth" as const };
    const unticked = { ...outlook, scopes: outlook.scopes.filter((scope) => scope !== "Files.Read.All") };
    const ready = { ...outlook, id: "microsoft:ok", email: "ready@contoso.com" };
    const listed = JSON.parse((await runAccountTool(context([google, one, signedOut, unticked, ready], stubFetch([]).stub), "list_accounts", {})).text).accounts as Array<{ email: string; fix?: string }>;
    const fixOf = (email: string) => listed.find((entry) => entry.email === email)!.fix;
    expect(fixOf(google.email)).toBe("Ask the person to open Settings → Accounts and choose Turn on (or Turn on all) next to Gmail (reading email), Gmail drafts and sending, Google Calendar, Google Drive for work@example.com.");
    expect(fixOf("one@example.com")).toBe("Ask the person to open Settings → Accounts and choose Turn on next to Google Calendar for one@example.com.");
    expect(fixOf("gone@example.com")).toMatch(/choose Sign in again next to gone@example\.com\. Until they do/);
    expect(fixOf(unticked.email)).toBe("Ask the person to open Settings → Accounts, choose Sign in again next to pat@contoso.com and allow OneDrive.");
    expect(fixOf("ready@contoso.com")).toBeUndefined();
  });
});
