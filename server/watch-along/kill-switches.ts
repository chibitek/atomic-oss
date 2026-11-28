// Where the Watch-Along transcript kill switches come from (spec, "Kill
// switch rules"). Three layers, each able to turn a source off; off wins
// (transcript-sources.ts decides):
//
//   settings  config.json `watchAlong`, written through PUT /api/watch-along/settings
//   managed   MDM WatchAlongPublicTranscript, WatchAlongAppClient and
//             WatchAlongOnDeviceSpeech (electron/managed-prefs.mjs), "on" or "off"
//   remote    a small JSON document next to the update feed that Engineering
//             can change without a release:
//             { "publicTranscript": false, "allowAppClient": false }
//
// Every layer is read again before each request. The remote document can
// only turn things off; it is fetched at the start of a session that could
// use the public page, and cached. When it cannot be reached, the last
// answer stands.
import { APP_CLIENT_SWITCH, KILL_SWITCH_IDS, type KillSwitchInputs } from "./transcript-sources.ts";

/** The switches a person, an organization or Engineering can set. */
export const WATCH_SWITCHES = [KILL_SWITCH_IDS["public-transcript"], APP_CLIENT_SWITCH, KILL_SWITCH_IDS["on-device"]] as const;
export type WatchSwitch = typeof WATCH_SWITCHES[number];
export type SwitchLayer = Partial<Record<WatchSwitch, boolean>>;

export const REMOTE_FLAGS_URL = "https://updates.example.invalid/atomic-updates/atomic/feed/flags/watch-along.json";
const MAX_REMOTE_BYTES = 16 * 1024;
const REMOTE_TIMEOUT_MS = 3_000;
const REMOTE_TTL_MS = 5 * 60_000;

/** Only the known switches with boolean values; everything else is dropped. */
export function switchLayer(raw: unknown): SwitchLayer {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const layer: SwitchLayer = {};
  for (const key of WATCH_SWITCHES) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === "boolean") layer[key] = value;
  }
  return layer;
}

/** The remote flag can only turn a source off. Turning one back on, or on for
 * people it is off for, stays a local choice (spec, "Ask first"). */
export function remoteLayer(raw: unknown): SwitchLayer {
  return Object.fromEntries(Object.entries(switchLayer(raw)).filter(([, value]) => value === false));
}

/** The MDM values as a layer: "on" is true, "off" is false, unset is no opinion. */
export function managedLayer(managed: { publicTranscript: "on" | "off" | null; appClient: "on" | "off" | null; onDeviceSpeech: "on" | "off" | null }): SwitchLayer {
  const layer: SwitchLayer = {};
  if (managed.publicTranscript) layer.publicTranscript = managed.publicTranscript === "on";
  if (managed.appClient) layer.allowAppClient = managed.appClient === "on";
  if (managed.onDeviceSpeech) layer.onDeviceSpeech = managed.onDeviceSpeech === "on";
  return layer;
}

export function killSwitchInputs(layers: { settings: SwitchLayer; managed: SwitchLayer; remote: SwitchLayer }): KillSwitchInputs {
  return { settings: { ...layers.settings }, managed: { ...layers.managed }, remote: { ...layers.remote } };
}

export type RemoteFetch = (url: string, init: { headers: Record<string, string>; redirect: "error"; signal: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  body?: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
}>;

async function readBounded(response: Awaited<ReturnType<RemoteFetch>>, maxBytes: number): Promise<string | null> {
  if (!response.body) {
    const text = await response.text();
    return Buffer.byteLength(text) > maxBytes ? null : text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** The remote flag document, cached. A 404 means Engineering has set
 * nothing, so the layer is empty; any other failure keeps the last answer. */
export class RemoteFlags {
  private layer: SwitchLayer = {};
  private fetchedAt = 0;
  private pending: Promise<void> | undefined;
  private readonly fetchImpl: RemoteFetch;
  private readonly url: string;
  private readonly now: () => number;

  constructor(fetchImpl: RemoteFetch, url = REMOTE_FLAGS_URL, now: () => number = Date.now) {
    this.fetchImpl = fetchImpl;
    this.url = url;
    this.now = now;
  }

  current(): SwitchLayer {
    return { ...this.layer };
  }

  /** Fetch when the cache is older than five minutes (or always with
   * `force`). Never throws. */
  refresh(force = false): Promise<void> {
    if (!force && this.fetchedAt && this.now() - this.fetchedAt < REMOTE_TTL_MS) return Promise.resolve();
    this.pending ??= this.load().finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private async load(): Promise<void> {
    try {
      const response = await this.fetchImpl(this.url, { headers: { accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS) });
      if (response.status === 404) {
        this.layer = {};
      } else if (response.ok) {
        const body = await readBounded(response, MAX_REMOTE_BYTES);
        if (body === null) return;
        this.layer = remoteLayer(JSON.parse(body));
      } else {
        return;
      }
      this.fetchedAt = this.now();
    } catch {
      // Unreachable or unreadable: the last answer stands.
    }
  }
}
