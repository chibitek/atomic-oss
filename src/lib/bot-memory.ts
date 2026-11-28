// Bot settings > Memory, client side: where a bot's memory lives (Nexus or
// this computer, and why), the person's Nexus memories in the bot's scope,
// and what the bot loads from PAW. Wire types mirror
// server/routes/nexus-memory.ts and server/paw/service.ts; the wording
// helpers are pure so the states can be tested without React.
import { api } from "@/state/store";
import { activeLocale, t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";

export type BotMemoryState = "connected" | "not_connected" | "off" | "hipaa_bot" | "personal_connection";

export interface BotMemoryView {
  state: BotMemoryState;
  scope: "work" | "personal";
  hipaaMode: boolean;
  readBack: boolean;
  pending: number;
  lastSentAt: number | null;
  lastError: string | null;
}

export interface PawBotLayer {
  id: "org" | "department" | "me";
  names: string[];
  files: number;
  updatedAt: number | null;
  locked: boolean;
}

export interface PawBotView {
  enabled: boolean;
  exists: boolean;
  organization: string;
  layers: PawBotLayer[];
  lastSync: { at: number; ok: boolean; message: string } | null;
  pendingChanges: number;
  filedChanges: number;
}

export interface BotMemoryOverview {
  nexus: BotMemoryView;
  account: { email: string; organization: string } | null;
  paw: PawBotView;
}

export interface BotMemoryItem {
  id: string;
  title: string;
  content: string;
  createdAt: string | null;
  updatedAt: string | null;
  bot: string | null;
  surface: string | null;
  scope: "work" | "personal";
}

export interface PawSuggestable {
  path: string;
  layer: "org" | "department";
  name: string;
}

const base = (botId: string) => `/api/nexus-memory/bots/${encodeURIComponent(botId)}`;

export function fetchBotMemoryOverview(botId: string): Promise<BotMemoryOverview> {
  return api(base(botId));
}

export async function fetchBotMemories(botId: string, query = ""): Promise<BotMemoryItem[]> {
  const q = query.trim();
  const { memories } = await api<{ memories: BotMemoryItem[] }>(`${base(botId)}/memories${q ? `?q=${encodeURIComponent(q)}` : ""}`);
  return memories;
}

export async function editBotMemory(botId: string, id: string, patch: { title?: string; content?: string }): Promise<BotMemoryItem> {
  const { memory } = await api<{ memory: BotMemoryItem }>(`${base(botId)}/memories/${id}`, { method: "PATCH", body: JSON.stringify(patch) });
  return memory;
}

export async function forgetBotMemory(botId: string, id: string): Promise<void> {
  await api(`${base(botId)}/memories/${id}`, { method: "DELETE" });
}

export async function fetchPawSuggestable(): Promise<PawSuggestable[]> {
  const { files } = await api<{ files: PawSuggestable[] }>("/api/paw/suggestable");
  return files;
}

export async function suggestPawChange(input: { path: string; why: string; text: string }): Promise<void> {
  await api("/api/paw/suggestions", { method: "POST", body: JSON.stringify(input) });
}

export async function openPaw(): Promise<void> {
  await api("/api/paw/open", { method: "POST", body: "{}" });
}

// ── wording ───────────────────────────────────────────────────────────

/** The sentence that says where this bot's memory is kept. The Private Bot,
 * saved to Nexus, says its memories are private. */
export function memoryStateText(state: BotMemoryState, botName: string, scope?: "work" | "personal"): string {
  if (state === "connected" && scope === "personal") return t("botMemory.nexus.private", { bot: botName });
  const keys: Record<BotMemoryState, LocaleKey> = {
    connected: "botMemory.nexus.connected",
    not_connected: "botMemory.nexus.notConnected",
    off: "botMemory.nexus.off",
    hipaa_bot: "botMemory.nexus.hipaaBot",
    personal_connection: "botMemory.nexus.personalConnection",
  };
  return t(keys[state], { bot: botName });
}

/** "Connected as erick@example.invalid · Chibitek", or just the email. */
export function accountText(account: { email: string; organization: string } | null): string {
  if (!account) return "";
  const who = account.email ? t("botMemory.nexus.connectedAs", { email: account.email }) : t("botMemory.nexus.connectedNoEmail");
  return account.organization ? `${who} · ${account.organization}` : who;
}

/** A short, localized "3 days ago". */
export function ago(at: number | string | null | undefined, now = Date.now()): string {
  if (at === null || at === undefined || at === "") return "";
  const time = typeof at === "number" ? at : Date.parse(at);
  if (!Number.isFinite(time)) return "";
  const seconds = Math.round((time - now) / 1000);
  const format = new Intl.RelativeTimeFormat(activeLocale(), { numeric: "auto" });
  const abs = Math.abs(seconds);
  if (abs < 60) return format.format(0, "second");
  if (abs < 3_600) return format.format(Math.round(seconds / 60), "minute");
  if (abs < 86_400) return format.format(Math.round(seconds / 3_600), "hour");
  if (abs < 30 * 86_400) return format.format(Math.round(seconds / 86_400), "day");
  if (abs < 365 * 86_400) return format.format(Math.round(seconds / (30 * 86_400)), "month");
  return format.format(Math.round(seconds / (365 * 86_400)), "year");
}

/** The layer's name as a row label. */
export function layerLabel(layer: PawBotLayer): string {
  if (layer.id === "org") return layer.names[0] ? t("botMemory.paw.layer.orgNamed", { name: layer.names[0] }) : t("botMemory.paw.layer.org");
  if (layer.id === "department") {
    return layer.names.length ? t("botMemory.paw.layer.departmentNamed", { name: layer.names.join(", ") }) : t("botMemory.paw.layer.department");
  }
  return t("botMemory.paw.layer.me");
}

/** "4 files · updated 3 days ago", or "Nothing here yet". */
export function layerDetail(layer: PawBotLayer, now = Date.now()): string {
  if (layer.files === 0) return t("botMemory.paw.layer.empty");
  const files = layer.files === 1 ? t("botMemory.paw.files.one") : t("botMemory.paw.files.many", { count: layer.files });
  const when = ago(layer.updatedAt, now);
  return when ? `${files} · ${t("botMemory.paw.updated", { when })}` : files;
}
