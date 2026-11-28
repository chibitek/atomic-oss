import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { MemoryCapacity, MemoryFileInfo, MemoryJournalRow } from "@/lib/memory";

// DesktopCapabilities reads `window.ogb` at module scope for its context
// default; the src suite runs under vitest's "node" environment (no
// window), so it is stubbed the way AccessSection.test.ts does.
vi.mock("../DesktopCapabilities", () => ({
  useDesktopCapabilities: () => ({ capabilities: { host: { homeDir: undefined, platform: "other" } } }),
}));

const { ConflictNotice, MemoryFileRows, MemoryGauge, MemoryJournalList, NexusMemoryCard, PawKnowledgeCard } = await import("./MemorySection");
import type { BotMemoryOverview, BotMemoryView, PawBotView } from "@/lib/bot-memory";

// renderToStaticMarkup HTML-escapes quotes and apostrophes; decode before
// comparing against plain-text fixtures.
function render(element: Parameters<typeof renderToStaticMarkup>[0]): string {
  return renderToStaticMarkup(element).replace(/&#x27;/g, "'").replace(/&quot;/g, '"');
}

const index = (overrides: Partial<MemoryCapacity> = {}): MemoryCapacity => ({
  lines: 40,
  bytes: 2_000,
  maxLines: 200,
  maxBytes: 24_000,
  loadedLines: 40,
  loadedBytes: 2_000,
  truncated: false,
  hash: "h",
  ...overrides,
});

describe("MemoryGauge", () => {
  it("always carries the plain sentence about what loads", () => {
    const markup = render(createElement(MemoryGauge, { index: index() }));
    expect(markup).toContain("only the first 200 lines load each turn");
    expect(markup).toContain('aria-valuenow="20"');
    expect(markup).toContain("bg-accent");
    expect(markup).not.toContain("bg-danger");
  });

  it("turns red and says how many lines are not being loaded", () => {
    const markup = render(createElement(MemoryGauge, { index: index({ lines: 260, loadedLines: 200, truncated: true }) }));
    expect(markup).toContain("60 lines are not being loaded");
    expect(markup).toContain("only the first 200 lines load each turn");
    expect(markup).toContain("bg-danger");
    // the bar never overflows its track
    expect(markup).toContain('aria-valuenow="100"');
  });
});

describe("ConflictNotice", () => {
  it("names the bot, promises nothing was saved, and offers both ways out", () => {
    const markup = render(createElement(ConflictNotice, { botName: "Scout", busy: false, onReload: vi.fn(), onOverwrite: vi.fn() }));
    expect(markup).toContain("Scout changed this file while you were editing.");
    expect(markup).toContain("Nothing has been saved.");
    expect(markup).toContain(">Reload<");
    expect(markup).toContain(">Overwrite with mine<");
  });
});

describe("MemoryFileRows", () => {
  const files: MemoryFileInfo[] = [
    { path: "memory/clients.md", name: "clients.md", bytes: 120, modifiedAt: Date.now() - 3 * 60_000 },
  ];

  it("lists files with size and age, and a delete control per row", () => {
    const markup = render(createElement(MemoryFileRows, { title: "Topic files", hint: "hint", files, onOpen: vi.fn(), onDelete: vi.fn() }));
    expect(markup).toContain("clients.md");
    expect(markup).toContain("120 B");
    expect(markup).toContain("3 min ago");
    expect(markup).toContain('aria-label="Delete clients.md"');
  });

  it("says None yet for an empty list", () => {
    expect(render(createElement(MemoryFileRows, { title: "Daily logs", hint: "", files: [], onOpen: vi.fn(), onDelete: vi.fn() }))).toContain("None yet.");
  });
});

describe("MemoryJournalList", () => {
  const now = Date.UTC(2026, 8, 10, 12, 0, 0);
  const rows: MemoryJournalRow[] = [
    {
      id: "r1",
      at: now - 3 * 60_000,
      botId: "b1",
      path: "MEMORY.md",
      actor: "bot",
      via: "turn",
      threadId: "t1",
      threadTitle: "Follow-up",
      kind: "edited",
      beforeHash: "a",
      afterHash: "b",
      diff: "--- a/MEMORY.md\n+++ b/MEMORY.md\n@@ -1,0 +1,2 @@\n+one\n+two",
      added: 2,
      removed: 0,
      canRevert: true,
    },
    {
      id: "r2",
      at: now - 26 * 3_600_000,
      botId: "b1",
      path: "memory/keys.md",
      actor: "bot",
      via: "turn",
      kind: "edited",
      beforeHash: "c",
      afterHash: "d",
      diff: "",
      added: 1,
      removed: 1,
      canRevert: false,
      revertUnavailableReason: "The earlier version contained sensitive text that was hidden, so it cannot be restored exactly.",
    },
  ];

  it("shows Loading… and the empty state", () => {
    expect(render(createElement(MemoryJournalList, { rows: null, botName: "Scout", reverting: null, onRevert: vi.fn() }))).toContain("Loading…");
    expect(render(createElement(MemoryJournalList, { rows: [], botName: "Scout", reverting: null, onRevert: vi.fn() }))).toContain("No changes recorded yet.");
  });

  it("reads each row as a sentence with the chat it came from, and offers Undo", () => {
    const markup = render(createElement(MemoryJournalList, { rows, botName: "Scout", reverting: null, onRevert: vi.fn(), now }));
    expect(markup).toContain("Scout added 2 lines to MEMORY.md");
    expect(markup).toContain("3 min ago");
    expect(markup).toContain("from chat “Follow-up”");
    expect(markup).toContain("+2 −0 · show what changed");
    expect(markup).toContain("+one");
    expect(markup.match(/>Undo</g)).toHaveLength(1);
    // the redacted row explains itself instead of offering an Undo it cannot honour
    expect(markup).toContain("Can't undo");
    expect(markup).toContain("sensitive text that was hidden");
    expect(markup).toContain("Scout rewrote 1 line in the keys topic");
    expect(markup).toContain("yesterday");
  });

  it("marks the row being undone", () => {
    const markup = render(createElement(MemoryJournalList, { rows, botName: "Scout", reverting: "r1", onRevert: vi.fn(), now }));
    expect(markup).toContain("Undoing…");
  });
});

// ── Memory saved to Nexus / Workspace knowledge (PAW) ────────────────────

const NOW = Date.parse("2026-10-02T18:00:00Z");
const nexusView = (state: BotMemoryView["state"], overrides: Partial<BotMemoryView> = {}): BotMemoryView => ({
  state, scope: state.startsWith("personal") ? "personal" : "work", hipaaMode: false, readBack: true, pending: 0, lastSentAt: null, lastError: null, ...overrides,
});
const pawView = (overrides: Partial<PawBotView> = {}): PawBotView => ({
  enabled: true,
  exists: true,
  organization: "Example Co",
  layers: [
    { id: "org", names: ["Example Co"], files: 4, updatedAt: NOW - 3 * 86_400_000, locked: true },
    { id: "department", names: ["Back Office"], files: 2, updatedAt: NOW - 2 * 3_600_000, locked: true },
    { id: "me", names: [], files: 1, updatedAt: NOW - 60_000 * 5, locked: false },
  ],
  lastSync: { at: NOW - 3_600_000, ok: true, message: "" },
  pendingChanges: 1,
  filedChanges: 0,
  ...overrides,
});
const overviewFor = (state: BotMemoryView["state"], extra: Partial<BotMemoryView> = {}): BotMemoryOverview => ({
  nexus: nexusView(state, extra),
  account: state === "connected" ? { email: "alex@example.com", organization: "Example Co" } : null,
  paw: pawView(),
});
const card = (overview: BotMemoryOverview | null, props: Record<string, unknown> = {}) =>
  render(createElement(NexusMemoryCard, { botId: "b1", botName: "Sample Bot", overview, onOpenSettings: vi.fn(), ...props }));

describe("NexusMemoryCard", () => {
  it("connected: says memory lives in Nexus on every device, who it is connected as, and lists memories with edit and forget", () => {
    const markup = card(overviewFor("connected", { pending: 2 }), {
      initialMemories: [{ id: "m1", title: "Sample Bot: Weekly report", content: "Sent the report to Alex.", createdAt: null, updatedAt: null, bot: "Sample Bot", surface: "atomic-mac", scope: "work" }],
    });
    expect(markup).toContain('data-memory-state="connected"');
    expect(markup).toContain("Memory saved to Nexus");
    expect(markup).toContain("kept in your Nexus account, so it is there on all your devices");
    expect(markup).toContain("Connected as alex@example.com · Example Co");
    expect(markup).toContain("Waiting to send: 2");
    expect(markup).toContain("Search what Sample Bot remembers");
    expect(markup).toContain("Sample Bot: Weekly report");
    expect(markup).toContain('aria-label="Edit"');
    expect(markup).toContain('aria-label="Forget"');
    // no file paths, no Obsidian, no raw MEMORY.md
    expect(markup).not.toMatch(/Obsidian|MEMORY\.md|\/Users\/|~\//);
  });

  it("without a verified organization, shows the email alone", () => {
    const overview = { ...overviewFor("connected"), account: { email: "alex@example.com", organization: "" } };
    const markup = card(overview, { initialMemories: [] });
    expect(markup).toContain("Connected as alex@example.com<");
    expect(markup).not.toContain("Connected as alex@example.com ·");
  });

  it("not connected: plain words and Connect Nexus, never an error", () => {
    const markup = card(overviewFor("not_connected"));
    expect(markup).toContain("Nexus is not connected yet, so Sample Bot keeps its memory on this computer only.");
    expect(markup).toContain(">Connect Nexus<");
    expect(markup).not.toContain("text-danger");
    expect(markup).not.toContain("Connected as");
    expect(markup).not.toContain("Search what Sample Bot remembers");
  });

  it("HIPAA: the bot's memory stays here and is never sent to Nexus", () => {
    const bot = card(overviewFor("hipaa_bot", { hipaaMode: true }));
    expect(bot).toContain("Sample Bot works under HIPAA, so its memory stays on this computer and is never sent to Nexus.");
    expect(bot).not.toContain("Search what Sample Bot remembers");
  });

  it("Private Bot: its memory is saved to Nexus as private, and says who never sees it", () => {
    const markup = card(overviewFor("connected", { scope: "personal" }), { initialMemories: [] });
    expect(markup).toContain("This is your Private Bot. What Sample Bot remembers is saved to your Nexus as private: only Sample Bot can read it. Your work bots, your company and Administrators never see it.");
    expect(markup).not.toContain("is kept in your Nexus account");
  });

  it("off: points at Memory settings", () => {
    expect(card(overviewFor("off"))).toContain(">Open Memory settings<");
  });

  it("an empty connected list says what will appear", () => {
    expect(card(overviewFor("connected"), { initialMemories: [] })).toContain("Nothing saved yet. After Sample Bot finishes a task, a short summary appears here.");
  });
});

describe("PawKnowledgeCard", () => {
  it("company bot: organization, department and you, with freshness, Open PAW and Suggest a change", () => {
    const markup = render(createElement(PawKnowledgeCard, { paw: pawView(), botName: "Sample Bot", personal: false, now: NOW }));
    expect(markup).toContain("Workspace knowledge (PAW)");
    expect(markup).toContain("Organization: Example Co");
    expect(markup).toContain("Department: Back Office");
    expect(markup).toContain(">You<");
    expect(markup).toContain("4 files · updated 3 days ago");
    expect(markup).toContain("Owner approves");
    expect(markup).toContain("Suggestions waiting for approval: 1");
    expect(markup).toContain(">Open PAW<");
    expect(markup).toContain(">Suggest a change<");
    expect(markup).not.toMatch(/workspace\/PAW|\/Users\//);
  });

  it("Private Bot: only your own notes, no Suggest a change", () => {
    const paw = pawView({ layers: [{ id: "me", names: [], files: 3, updatedAt: NOW - 60_000, locked: false }] });
    const markup = render(createElement(PawKnowledgeCard, { paw, botName: "Sunny", personal: true, now: NOW }));
    expect(markup).toContain("Your Private Bot reads only your own notes.");
    expect(markup).not.toContain("Organization");
    expect(markup).not.toContain("Suggest a change");
  });

  it("not set up: says so plainly", () => {
    const markup = render(createElement(PawKnowledgeCard, { paw: pawView({ exists: false, layers: [] }), botName: "Sample Bot", personal: false, now: NOW }));
    expect(markup).toContain("PAW is not set up on this computer yet.");
    expect(markup).not.toContain("Open PAW");
  });
});
