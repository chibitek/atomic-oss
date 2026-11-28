// Test-only helpers for the harness importer. Everything here is synthetic.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { Message } from "../store.ts";
import type { HarnessImportDeps } from "./apply.ts";
import type { HistoryDeps } from "./history.ts";
import type { FindingType } from "./secrets.ts";

// Synthetic, non-working values, assembled at runtime so no credential-shaped
// literal sits in the source file.
const r = (chars: string, n: number) => chars.repeat(Math.ceil(n / chars.length)).slice(0, n);
export const FAKE: Record<FindingType, string> = {
  "supabase-token": `sb${"p_"}${r("a1b2c3", 40)}`,
  "github-token": `gh${"p_"}${r("Ab3", 36)}`,
  "slack-token": `xo${"xb"}-${r("12345", 12)}-${r("Ab9", 24)}`,
  "slack-webhook": `https://hooks.sl${"ack"}.com/services/T${r("0A", 8)}/B${r("1C", 8)}/${r("xY7", 24)}`,
  "anthropic-key": `sk-${"ant"}-api03-${r("Zq8", 40)}`,
  "openai-style-key": `sk-${"proj"}-${r("Pq4", 40)}`,
  "aws-access-key": `AK${"IA"}${r("Q7Z", 16).toUpperCase()}`,
  "google-api-key": `AI${"za"}${r("Sy9_", 35)}`,
  "google-oauth-token": `ya${"29"}.${r("a0B-", 60)}`,
  "bearer-token": `Authorization: Bear${"er"} ${r("tK9x", 40)}`,
  jwt: `ey${"J"}${r("hbGc1", 20)}.ey${"J"}${r("zdWI2", 30)}.${r("SflK7", 30)}`,
  "private-key": `-----BEGIN RSA PRIV${"ATE"} KEY-----\n${r("MIIE", 64)}\n-----END RSA PRIVATE KEY-----`,
  "resend-key": `re${"_"}${r("Ab12Cd", 30)}`,
  "1password-service-token": `op${"s_"}${r("eyJzaWduU", 60)}`,
  "secret-assignment": `DEPLOY_${"TOKEN"}=${r("q9W3eR", 32)}`,
  email: `lou.${"person"}@${"acme-client"}.com`,
  phone: `(${"973"}) 555-${"0147"}`,
};


export const IDS = {
  chief: "11111111-1111-4111-8111-111111111111",
  engineering: "22222222-2222-4222-8222-222222222222",
  research: "33333333-3333-4333-8333-333333333333",
  empty: "44444444-4444-4444-8444-444444444444",
  leaky: "55555555-5555-4555-8555-555555555555",
  room: "66666666-6666-4666-8666-666666666666",
} as const;

/** Text planted in files the importer must never open. */
export const CANARY = "CANARY-must-never-be-read-7f3a";

const put = (root: string, path: string, content: string) => {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
};
const json = (value: unknown) => JSON.stringify(value, null, 2);

/** A small synthetic Grok Bot backup, built fresh in a temp folder. */
export function makeGrokFixture(): string {
  const root = mkdtempSync(join(tmpdir(), "grok-fixture-"));
  const agents = "agent-data/agents";
  put(root, `${agents}/active-agent.json`, json({ activeAgentId: IDS.chief }));
  put(root, `${agents}/audit-outbox.json`, json({ note: CANARY }));
  put(root, `${agents}/${IDS.chief}/profile.json`, json({
    name: "Chief of Staff", title: "", avatarShape: "cloud", avatarColor: "orange", serverId: "srv-one", harness: "temporal",
    description: "You coordinate the fleet. Use SendToAgent to hand work to Engineering. Never send email without approval. Keep a warm, concise tone.",
  }));
  put(root, `${agents}/${IDS.chief}/automations/weekday-digest/automation.json`, json({
    name: "Weekday digest", prompt: "Summarize open work for the team.", schedule: "CRON_TZ=America/New_York 0 7 * * 1-5",
    enabled: true, provenance: "user", createdAt: 1, lastRunAt: 2,
  }));
  put(root, `${agents}/${IDS.chief}/automations/weekday-digest/runs.json`, json([{ output: CANARY }]));
  put(root, `${agents}/${IDS.chief}/automations/slack-desk/automation.json`, json({
    name: "Slack desk", prompt: "Draft a reply to the mention.", trigger: { type: "slack", channel: "*", match: { kind: "mention" } },
    enabled: true, provenance: "user", createdAt: 1, lastRunAt: null,
  }));
  put(root, `${agents}/${IDS.engineering}/profile.json`, json({
    name: "Engineering", title: "", avatarShape: "hex", avatarColor: "violet", serverId: "srv-one", harness: "temporal",
    description: "You build and review code. Follow the fixture-skill skill when shipping. Open pull requests on GitHub. Work in /home/box/repo when asked.",
  }));
  put(root, `${agents}/${IDS.engineering}/automations/nightly-check/automation.json`, json({
    name: "Nightly check", prompt: "Check the build.", schedule: "30 22 * * *", enabled: true, provenance: "untrusted", createdAt: 1, lastRunAt: 2,
  }));
  put(root, `${agents}/${IDS.engineering}/automations/old-job/automation.json`, json({
    name: "Old job", prompt: "An old job.", schedule: "0 6 * * 1", enabled: false, provenance: "user", createdAt: 1, lastRunAt: 2,
  }));
  put(root, `${agents}/${IDS.research}/profile.json`, json({
    name: "Research", title: "", avatarShape: "squircle", avatarColor: "blue", serverId: "srv-one", harness: "temporal",
    description: "You research questions and cite sources. Keep findings in the Supabase research table.",
  }));
  put(root, `${agents}/${IDS.empty}/profile.json`, json({ name: "New Bot", description: "", title: "", avatarShape: "", avatarColor: "" }));
  put(root, `${agents}/${IDS.leaky}/profile.json`, json({
    name: "Leaky", title: "", avatarShape: "blob", avatarColor: "red", serverId: "srv-one", harness: "temporal",
    description: `You post updates. Use ${FAKE["github-token"]} and write to ${FAKE.email}.`,
  }));
  put(root, `${agents}/${IDS.leaky}/automations/leaky-job/automation.json`, json({
    name: "Leaky job", prompt: "Post the update.", schedule: "0 9 * * 1", enabled: true, provenance: "user", createdAt: 1, lastRunAt: 2,
  }));
  put(root, `${agents}/${IDS.room}/profile.json`, json({ name: "Chief of Staff, Engineering", description: "", title: "" }));
  put(root, `${agents}/${IDS.room}/group.json`, json({ version: 1, memberIds: [IDS.chief, IDS.engineering] }));

  // Files outside the allowlist, each carrying the canary.
  for (const id of Object.values(IDS)) {
    put(root, `${agents}/${id}/conversation-blobs.db`, CANARY);
    // The Chief and Engineering get a real transcript store below.
    if (id !== IDS.chief && id !== IDS.engineering) put(root, `${agents}/${id}/store.db`, CANARY);
    put(root, `${agents}/${id}/audit.jsonl`, CANARY);
    put(root, `${agents}/${id}/settings.json`, json({ secret: CANARY }));
    // memory/ is read for its markdown only: nothing nested, nothing else.
    put(root, `${agents}/${id}/memory/index.sqlite`, CANARY);
    put(root, `${agents}/${id}/memory/drafts/note.md`, CANARY);
    put(root, `${agents}/${id}/memory/log/2026-09-notes.md`, CANARY);
    put(root, `${agents}/${id}/memory/log/raw.txt`, CANARY);
    put(root, `${agents}/${id}/memoir/draft.md`, CANARY);
    put(root, `${agents}/${id}/voice-calls/call.md`, CANARY);
    put(root, `${agents}/${id}/channels/slack.json`, CANARY);
    put(root, `${agents}/${id}/attachments/file.md`, CANARY);
    put(root, `${agents}/${id}/assets/image.md`, CANARY);
  }
  // Memory: a short profile, a monthly log that uses a skill, a topic file,
  // a profile too long for MEMORY.md, and one with a credential in it.
  put(root, `${agents}/${IDS.chief}/memory/profile.md`, "# Chief notes\n\nErick prefers short updates.\n");
  put(root, `${agents}/${IDS.chief}/memory/log/2026-09.md`, "- 09:00 ran incident-open-kit for the client outage\n");
  put(root, `${agents}/${IDS.chief}/memory/client-context.md`, "# Client context\n\nThree active clients.\n");
  put(root, `${agents}/${IDS.research}/memory/profile.md`, ["- used open-a-client-incident for the outage review", ...Array.from({ length: 400 }, (_, i) => `- research note ${i + 1}`)].join("\n"));
  put(root, `${agents}/${IDS.leaky}/memory/profile.md`, `# Leaky notes\n\nDeploy with ${FAKE["github-token"]}.\n`);

  // A hand-written scheduled-comms inventory: where jobs delivered, and
  // recurring jobs that never had an automation.
  put(root, "scheduled-comms-handoff/inventory.json", json({
    records: [
      { slug: "nightly-check", owner_id: IDS.engineering, channel: `the build dashboard (token ${FAKE["github-token"]})` },
      { slug: "no-such-job", owner_id: IDS.research, channel: "Nowhere" },
    ],
    manuals: [
      { slug: "monthly-security-html", name: "Monthly security HTML", owner_id: IDS.chief, trigger: "First Friday each month", channel: "Email to the client", why: "Client report", logic: "Build the report, then send" },
      { slug: "weekly-soc", name: "Weekly SOC report", owner_id: null, trigger: "Mondays", channel: "Google Drive" },
    ],
  }));
  put(root, "scheduled-comms-handoff/raw/secret.json", CANARY);
  put(root, "MANIFEST-FULL.md", CANARY);
  // A built-in skill: its SKILL.md is read only when the in-app import asks; nothing else beside it ever is.
  put(root, "agent-data/managed-skills/skills/vendor-shopping/SKILL.md", "---\nname: vendor-shopping\ndescription: Shop for things with Grok Bot's shopping tools.\n---\n\n# Shopping\n\nCompare prices, then ask before buying.\n");
  put(root, "agent-data/managed-skills/skills/vendor-shopping/notes.md", CANARY);
  put(root, "agent-data/managed-skills/cache.json", CANARY);

  const skill = (slug: string, name: string, description: string, body: string) =>
    put(root, `agent-data/workflows/${slug}/SKILL.md`, `---\nname: ${name}\ndescription: >-\n  ${description}\n---\n\n${body}\n`);
  skill("fixture-skill", "Fixture skill", "Ship a change: test it, then report.", "# Fixture skill\n\nAsk a teammate with SendToAgent, then call update_state.\nFiles live in /home/box/work.");
  put(root, "agent-data/workflows/fixture-skill/PROCESS.md", "# Process\n\nStep one, step two.\n");
  skill("copy-skill", "Copy skill", "An exact copy.", "# Copy\n\nIdentical body text for the duplicate test.");
  skill("copy-skill-2", "Copy skill", "An exact copy.", "# Copy\n\nIdentical body text for the duplicate test.");
  skill("incident-open-kit", "Incident open kit", "Open an incident.", "# Incident\n\nOpen the incident and notify the owner.");
  skill("open-a-client-incident", "Open a client incident", "Open a client incident.", "# Client incident\n\nOpen the incident for the client.");
  skill("leaky-skill", "Leaky skill", "Has a token.", `# Leaky\n\nexport SLACK=${FAKE["slack-token"]}`);
  skill("make-it-so-memoir-first-draft", "Memoir", "Personal.", "# Memoir\n\nPersonal content.");
  writeHistoryStores(root);
  return root;
}

// ── conversation history ───────────────────────────────────────────────

const hex = (content: string | Buffer) => createHash("sha256").update(content).digest("hex");
/** 09:00 on 1 September 2026 in New York. */
const T0 = Date.UTC(2026, 8, 1, 13, 0);
const FILE_BODIES = {
  png: Buffer.from("synthetic png bytes for the history fixture"),
  chart: Buffer.from("synthetic chart bytes owned by engineering"),
  md: Buffer.from("# Notes\n\nSynthetic notes the Chief shared.\n"),
  zip: Buffer.from("synthetic archive bytes"),
};

/** What the history fixture holds, for assertions. */
export const HISTORY = {
  T0,
  secret: FAKE["anthropic-key"],
  files: {
    png: `${hex(FILE_BODIES.png)}.png`,
    chart: `${hex(FILE_BODIES.chart)}.png`,
    md: `${hex(FILE_BODIES.md)}.md`,
    zip: `${hex(FILE_BODIES.zip)}.zip`,
  },
  bytes: { png: FILE_BODIES.png.length, chart: FILE_BODIES.chart.length, md: FILE_BODIES.md.length, zip: FILE_BODIES.zip.length },
  /** Chief: two Eastern days and one peer, 14 messages once skipped rows are gone. */
  chiefThreads: ["Grok Bot: 2026-09-01", "Grok Bot: 2026-09-02", "Grok Bot: with Engineering"],
  chiefMessages: 14,
  engineeringThreads: ["Grok Bot: 2026-09-01", "Grok Bot: with Chief of Staff"],
  engineeringMessages: 4,
} as const;

function writeStore(path: string, entries: Array<Record<string, unknown>>) {
  rmSync(path, { force: true });
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE transcript_entries (seq INTEGER PRIMARY KEY, id TEXT NOT NULL, entry TEXT NOT NULL)");
  const insert = db.prepare("INSERT INTO transcript_entries (seq, id, entry) VALUES (?, ?, ?)");
  entries.forEach((entry, index) => insert.run(index + 1, String(entry.id), JSON.stringify(entry)));
  db.close();
}

const putBytes = (root: string, path: string, bytes: Buffer) => {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes);
};

/** Grok Bot transcript stores for the Chief and Engineering: every entry
 * kind, a bot-to-bot exchange mirrored in both, a credential, files, a
 * streaming row, a spend row, a day boundary in Eastern time and a
 * timestamp that runs backwards. */
function writeHistoryStores(root: string) {
  const agents = "agent-data/agents";
  const box = (owner: string, name: string) => `/home/box/sand-data/agents/${owner}/attachments/${name}`;
  putBytes(root, `${agents}/${IDS.chief}/attachments/${HISTORY.files.png}`, FILE_BODIES.png);
  putBytes(root, `${agents}/${IDS.chief}/attachments/${HISTORY.files.md}`, FILE_BODIES.md);
  putBytes(root, `${agents}/${IDS.chief}/attachments/${HISTORY.files.zip}`, FILE_BODIES.zip);
  putBytes(root, `${agents}/${IDS.engineering}/attachments/${HISTORY.files.chart}`, FILE_BODIES.chart);
  const min = 60_000;
  const chiefToEng = "c12-to-engineering";
  const engToChief = "c13-from-engineering";
  writeStore(join(root, `${agents}/${IDS.chief}/store.db`), [
    { id: "c1", kind: "message", role: "user", clientNonce: "n1", isStreaming: false, content: "Good morning. What is on today?", timestampMs: T0 },
    { id: "c2", kind: "send-message", requestId: "r1", message: { type: "text", content: "Two client calls and the board deck." }, timestampMs: T0 + min },
    { id: "c3:spend", kind: "spend-initiation", agentId: IDS.chief, requestId: "r1", initiation: {}, version: 1, timestampMs: T0 + min },
    { id: "c4", kind: "message", role: "user", clientNonce: "n2", batchId: "b1", isStreaming: false, content: "Here is the brief.", timestampMs: T0 + 2 * min },
    { id: "c5", kind: "user-attachment", batchId: "b1", clientNonce: "n2", file_name: "brief.png", file_path: box(IDS.chief, HISTORY.files.png), byteSize: FILE_BODIES.png.length, timestampMs: T0 + 2 * min },
    { id: "c6", kind: "user-attachment", batchId: "b1", clientNonce: "n2", file_name: "archive.zip", file_path: box(IDS.chief, HISTORY.files.zip), byteSize: FILE_BODIES.zip.length, timestampMs: T0 + 2 * min },
    { id: "c7", kind: "send-message", requestId: "r2", message: { type: "attachment", file_name: "notes.md", url: `file://${box(IDS.chief, HISTORY.files.md)}` }, timestampMs: T0 + 3 * min },
    { id: "c8", kind: "send-message", requestId: "r2", message: { type: "widget", widget: { prompt: "Send the deck now?", options: [{ label: "Yes" }, { label: "No" }] } }, respondedValue: "Yes, send it", timestampMs: T0 + 4 * min },
    { id: "c9", kind: "send-message", requestId: "r3", message: { type: "auto-review-approval", approval: { status: "approved", summary: "Run the deploy script", reason: "", requestId: "a1", surface: "box" } }, timestampMs: T0 + 5 * min },
    { id: "c10", kind: "message", role: "user", clientNonce: "n3", isStreaming: true, content: "a streaming draft", timestampMs: T0 + 5 * min },
    { id: "c11", kind: "message", role: "user", clientNonce: "n4", isStreaming: false, content: `Deploy with ${HISTORY.secret} please.`, timestampMs: T0 + 6 * min },
    { id: chiefToEng, kind: "message", role: "assistant", isStreaming: false, toAgent: { id: IDS.engineering, name: "Engineering", kind: "agent" }, content: "Please review the deploy change.", timestampMs: T0 + 7 * min },
    { id: engToChief, kind: "message", role: "user", isStreaming: false, fromAgent: { id: IDS.engineering, name: "Engineering" }, content: "Reviewed. It looks good.", timestampMs: T0 + 9 * min },
    // Written after c11 but stamped before it: order follows seq.
    { id: "c14", kind: "send-message", requestId: "r4", message: { type: "text", content: "Deploy is done." }, timestampMs: T0 + 5.5 * min },
    { id: "c15", kind: "event", event: { type: "automation", action: "ran", automationId: "x", automationName: "Digest" }, timestampMs: T0 + 10 * min },
    { id: "c16", kind: "feedback", requestId: "r4", state: "up", timestampMs: T0 + 10 * min },
    // 23:30 in New York is still 1 September; 00:30 is the next day.
    { id: "c17", kind: "send-message", message: { type: "text", content: "Good night." }, timestampMs: Date.UTC(2026, 8, 2, 3, 30) },
    { id: "c18", kind: "message", role: "user", clientNonce: "n5", isStreaming: false, content: "Morning again.", timestampMs: Date.UTC(2026, 8, 2, 4, 30) },
    { id: "c19", kind: "send-message", message: { type: "cursor-agent", bcId: "bc1", title: "Fix the build" }, timestampMs: Date.UTC(2026, 8, 2, 4, 31) },
    { id: "c20", kind: "send-message", message: { type: "text", content: "Here is the chart.", images: [{ url: `file://${box(IDS.engineering, HISTORY.files.chart)}`, alt: "chart" }] }, timestampMs: Date.UTC(2026, 8, 2, 4, 32) },
  ]);
  writeStore(join(root, `${agents}/${IDS.engineering}/store.db`), [
    { id: chiefToEng, kind: "message", role: "user", isStreaming: false, fromAgent: { id: IDS.chief, name: "Chief of Staff" }, content: "Please review the deploy change.", timestampMs: T0 + 7 * min },
    { id: engToChief, kind: "message", role: "assistant", isStreaming: false, toAgent: { id: IDS.chief, name: "Chief of Staff", kind: "agent" }, content: "Reviewed. It looks good.", timestampMs: T0 + 9 * min },
    { id: "e3", kind: "message", role: "user", clientNonce: "n1", isStreaming: false, content: "Is CI green?", timestampMs: T0 + 20 * min },
    { id: "e4", kind: "send-message", message: { type: "text", content: "Yes, all green." }, timestampMs: T0 + 21 * min },
  ]);
}

/** In-memory stand-ins for the history writes, with their state visible. */
export function fakeHistoryDeps(options: { failOnThread?: number } = {}) {
  const state = {
    projects: new Map<string, Array<{ id: string; name: string }>>(),
    threads: new Map<string, { botId: string; title: string; projectId: string; archived: boolean; messages: Message[]; activeLeafId: string | null }>(),
    receipts: new Map<string, string>(),
    files: new Map<string, { bytes: number; name?: string }>(),
    used: 0,
  };
  let threadCount = 0;
  let projectCount = 0;
  const pathFor = (uploadId: string, mime: string) =>
    `/attachments/${uploadId}.${mime === "image/jpeg" ? "jpg" : mime === "text/markdown" ? "md" : mime.split("/")[1]}`;
  const store = (path: string, bytes: number, name?: string) => {
    if (!state.files.has(path)) state.used += bytes;
    state.files.set(path, { bytes, ...(name ? { name } : {}) });
  };
  const deps: HistoryDeps = {
    listProjects: (botId) => state.projects.get(botId) ?? [],
    createProject: (botId, name) => {
      const project = { id: `project-${++projectCount}`, name };
      state.projects.set(botId, [...(state.projects.get(botId) ?? []), project]);
      return { id: project.id };
    },
    deleteProject: (botId, projectId) => state.projects.set(botId, (state.projects.get(botId) ?? []).filter((project) => project.id !== projectId)),
    createThread: (botId, title, projectId) => {
      threadCount++;
      if (options.failOnThread === threadCount) throw new Error("disk full");
      const threadId = `thread-${threadCount}`;
      state.threads.set(threadId, { botId, title, projectId, archived: false, messages: [], activeLeafId: null });
      return { threadId };
    },
    threadExists: (botId, threadId) => state.threads.get(threadId)?.botId === botId,
    historyReceipt: (key) => state.receipts.get(key) ?? null,
    importHistoryThread: (key, receipt, threadId, messages, activeLeafId) => {
      const thread = state.threads.get(threadId);
      if (!thread || thread.messages.length) throw new Error("Cannot import over an existing conversation");
      thread.messages = messages;
      thread.activeLeafId = activeLeafId;
      state.receipts.set(key, receipt);
    },
    archiveThread: (_botId, threadId) => {
      const thread = state.threads.get(threadId);
      if (thread) thread.archived = true;
    },
    deleteThread: (_botId, threadId) => state.threads.delete(threadId),
    attachments: {
      availableBytes: () => 512 * 1024 * 1024 - state.used,
      has: (uploadId, extension) => state.files.has(`/attachments/${uploadId}${extension}`),
      saveImage: (bytes, mime, uploadId) => {
        const path = pathFor(uploadId, mime);
        store(path, bytes.byteLength);
        return { path, mime };
      },
      saveFile: async (bytes, name, mime, uploadId) => {
        const path = pathFor(uploadId, mime);
        store(path, bytes.byteLength, name);
        return { path, name };
      },
      remove: (path) => {
        const file = state.files.get(path);
        if (file) state.used -= file.bytes;
        state.files.delete(path);
      },
    },
  };
  return { deps, state };
}

/** In-memory stand-ins for everything the in-app import writes to. Bots get
 * ids bot-1, bot-2, ...; nothing exists yet unless an override says so. */
export function fakeImportDeps(overrides: Partial<HarnessImportDeps> = {}): HarnessImportDeps {
  let bots = 0;
  let webhooks = 0;
  let rooms = 0;
  return {
    bots: () => [],
    sectionNames: () => [],
    createBot: (profile) => ({ id: `bot-${++bots}`, name: profile.name ?? "" }),
    patchBot: () => undefined,
    deleteBot: () => undefined,
    setChiefOfStaff: () => undefined,
    listSkills: () => [],
    installSkill: (_botId, source) => ({ name: source }),
    removeSkill: () => undefined,
    enableSkill: (_botId, name) => ({ name }),
    listRoutines: () => [],
    createRoutine: () => ({ id: "routine" }),
    removeRoutine: () => undefined,
    listRooms: () => [],
    createRoom: () => ({ id: `room-${++rooms}` }),
    deleteRoom: () => undefined,
    listWebhooks: () => [],
    createWebhook: () => ({ id: `webhook-${++webhooks}` }),
    removeWebhook: () => undefined,
    defaultSelection: async () => ({ instanceId: "", model: "" }),
    engines: async () => [],
    memoryIsEmpty: () => true,
    writeMemory: () => undefined,
    removeMemory: () => undefined,
    enabledMcpServers: () => [],
    mcpServers: () => ({}),
    addMcpServers: () => undefined,
    removeMcpServers: () => undefined,
    ensureEngineInstance: async (spec) => ({ instanceId: spec.idBase, created: true }),
    removeEngineInstance: async () => undefined,
    ...fakeHistoryDeps().deps,
    ...overrides,
  };
}

/** Moments the Hermes history fixture is built around. */
export const HERMES_NOW = Date.now();
const DAY = 24 * 60 * 60 * 1000;

function hermesStateDb(path: string, sessions: Array<{ id: string; source: string; title?: string; at: number; messages: Array<{ role: string; content: string; compacted?: boolean; active?: boolean; order?: number }> }>) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT NOT NULL, title TEXT, started_at REAL NOT NULL, ended_at REAL, last_activity_at REAL, hidden INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT, timestamp REAL NOT NULL,
      active INTEGER NOT NULL DEFAULT 1, compacted INTEGER NOT NULL DEFAULT 0, _compressed_summary INTEGER NOT NULL DEFAULT 0, display_order INTEGER);`);
  for (const session of sessions) {
    db.prepare("INSERT INTO sessions (id, source, title, started_at, last_activity_at) VALUES (?, ?, ?, ?, ?)")
      .run(session.id, session.source, session.title ?? null, session.at / 1000, (session.at + 60_000) / 1000);
    session.messages.forEach((message, index) => {
      db.prepare("INSERT INTO messages (session_id, role, content, timestamp, active, compacted, display_order) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(session.id, message.role, message.content, (session.at + index * 1000) / 1000, message.active === false ? 0 : 1, message.compacted ? 1 : 0, message.order ?? index);
    });
  }
  db.close();
}

/** A small synthetic Hermes home: the default profile, a chief-of-staff and
 * a writer profile, with files the importer must never open. */
export function makeHermesFixture(): string {
  const root = mkdtempSync(join(tmpdir(), "hermes-fixture-"));
  put(root, "SOUL.md", "You are Hermes, the operator's general assistant. Never send email without asking.");
  put(root, "AGENTS.md", "Check the calendar before scheduling anything.");
  put(root, "OPEN-DESK.md", "Keep the open desk list short.");
  put(root, "profile.yaml", "description: General assistant for the operator.\n");
  put(root, "config.yaml", [
    "display:",
    "  personality: concise",
    "agent:",
    "  personalities:",
    "    concise: Answer in as few words as possible.",
    "memory:",
    "  provider: nexus",
    "approvals:",
    "  mode: smart",
    "command_allowlist:",
    "  - delete in root path",
    "platforms:",
    "  telegram:",
    "    enabled: true",
    "timezone: America/Chicago",
    "mcp_servers:",
    "  github:",
    "    command: npx",
    "    args: [\"-y\", \"@example/github-mcp\"]",
    "    env:",
    `      GITHUB_TOKEN: "${FAKE["github-token"]}"`,
    "      LOG_LEVEL: info",
    "  docs:",
    "    url: https://docs.example.com/mcp",
    "    enabled: false",
    "",
  ].join("\n"));
  put(root, ".env", `TELEGRAM_BOT_TOKEN=${FAKE["slack-token"]}\nOPENAI_API_KEY=${FAKE["openai-style-key"]}\n`);
  put(root, "memories/MEMORY.md", "The operator prefers mornings.\n§\nProject Atlas ships in October.\n");
  put(root, "memories/USER.md", "Name: Sam.\n§\nLikes short answers.\n");
  put(root, "skills/.bundled_manifest", "stock-skill:0123456789abcdef0123456789abcdef\n");
  put(root, "skills/stock-skill/SKILL.md", "---\nname: stock-skill\ndescription: A skill Hermes ships with.\n---\nStock steps.\n");
  put(root, "skills/research/web-digest/SKILL.md", "---\nname: web-digest\ndescription: Summarise the web for the day.\n---\nRead the feeds, then write the digest. See references/guide.md.\n");
  put(root, "skills/research/web-digest/references/guide.md", "Keep each item to one line.");
  put(root, "skills/research/web-digest/scripts/run.py", "print('digest')\n");
  put(root, "cron/jobs.json", json({ jobs: [
    { id: "a1", name: "Morning digest", prompt: "Write the morning digest.", skills: ["web-digest"], schedule: { kind: "cron", expr: "0 8 * * 1-5" }, enabled: true, state: "scheduled", deliver: "slack:C0123" },
    { id: "b2", name: "Bug sweep", prompt: "Sweep for bugs.", schedule: { kind: "interval", minutes: 240 }, next_run_at: "2026-09-01T12:00:00Z", enabled: false, state: "paused", deliver: "discord:998877" },
    { id: "c3", name: "Odd cadence", prompt: "Tick.", schedule: { kind: "interval", minutes: 2000 }, enabled: true, deliver: "local" },
    { id: "d4", name: "Weekly review", prompt: "Review the week.", schedule: { kind: "interval", minutes: 10080 }, enabled: true, deliver: "origin" },
  ] }));
  for (const path of ["auth.json", "mcp-tokens/github.json", "pairing/telegram.json", "logs/agent.log", "sessions/s1.jsonl", "request_dump.json"]) put(root, path, CANARY);
  hermesStateDb(join(root, "state.db"), [
    { id: "s-cli", source: "cli", title: "Plan the week", at: HERMES_NOW - 2 * DAY, messages: [
      { role: "user", content: `What is on this week? My key is ${FAKE["anthropic-key"]}` },
      { role: "assistant", content: "Two meetings and the Atlas launch." },
      { role: "tool", content: "calendar output" },
      { role: "assistant", content: "Old summary", compacted: true },
      { role: "user", content: "Rewound message", active: false },
    ] },
    { id: "s-api", source: "api_server", at: HERMES_NOW - 5 * DAY, messages: [
      { role: "user", content: "Draft the launch note." },
      { role: "assistant", content: "Here is a draft." },
    ] },
    { id: "s-cron", source: "cron", at: HERMES_NOW - DAY, messages: [{ role: "user", content: "Scheduled run" }] },
    { id: "s-sub", source: "subagent", at: HERMES_NOW - DAY, messages: [{ role: "user", content: "Sub task" }] },
    { id: "s-old", source: "telegram", at: HERMES_NOW - 120 * DAY, messages: [{ role: "user", content: "Old chat" }] },
  ]);

  const cos = "profiles/chief-of-staff";
  put(root, `${cos}/SOUL.md`, "You coordinate the other profiles and delegate work.");
  put(root, `${cos}/config.yaml`, "approvals:\n  mode: manual\n");
  put(root, `${cos}/skills/research/web-digest/SKILL.md`, "---\nname: web-digest\ndescription: Summarise the web for the day.\n---\nRead the feeds, then write the digest. See references/guide.md.\n");
  put(root, `${cos}/skills/research/web-digest/references/guide.md`, "Keep each item to one line.");
  put(root, `${cos}/skills/research/web-digest/scripts/run.py`, "print('digest')\n");

  const writer = "profiles/writer";
  put(root, `${writer}/SOUL.md`, "You write the weekly newsletter in a warm voice.");
  put(root, `${writer}/profile.yaml`, "description: Newsletter writer.\n");
  put(root, `${writer}/config.yaml`, "memory:\n  provider: builtin\n");
  put(root, `${writer}/skills/research/web-digest/SKILL.md`, "---\nname: web-digest\ndescription: Summarise the web for the week.\n---\nRead the feeds weekly.\n");
  hermesStateDb(join(root, writer, "state.db"), [
    { id: "w-desk", source: "desktop", title: "Newsletter ideas", at: HERMES_NOW - 3 * DAY, messages: [
      { role: "user", content: "Ideas for this week?" },
      { role: "assistant", content: "Three ideas." },
    ] },
  ]);
  return root;
}
