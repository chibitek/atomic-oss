// Atomic Live in the renderer (docs/atomic-live.md). The driver ties three parts
// together and holds no secrets:
//   the server session (server/routes/atomic-live.ts): decide, run instant steps,
//     hold the bot's hands while paused;
//   the desktop bridge (electron/atomic-live-controller.mjs): HUD pill, pointing
//     overlay, Esc kill switch, input guard, change-gated screen sampler;
//   the store: a request that needs the bot goes to it as a normal message,
//     so its class routing and the quota fallback apply as for any turn.
//   the voice (src/lib/atomic-live-voice.ts): hands-free listening through
//     Atomic's on-device speech helper; each spoken turn is an utterance.
// Privacy: what the person types or says is sent once and never stored here.
import { createAtomicLiveVoice, type AtomicLiveMicView, type AtomicLiveSpeechBridge, type AtomicLiveVoice } from "./atomic-live-voice";
import type { DuplexVoiceAdapter } from "./duplex-voice";

export type AtomicLiveState = "off" | "active" | "paused";

export type AtomicLiveShieldKind = "incognito";

export interface AtomicLiveShieldState {
  kind: AtomicLiveShieldKind;
  reason: string;
}

export interface AtomicLiveReceipt {
  id: string;
  atMs: number;
  kind: "instant" | "visual" | "plan" | "refused" | "control" | "shield";
  label: string;
  durationMs: number | null;
  outcome: "ok" | "refused" | "shielded" | "uncertain";
}

export interface AtomicLiveSnapshot {
  botId: string | null;
  state: AtomicLiveState;
  pausedBy: string | null;
  lastAction: string | null;
  lastRefusal: string | null;
  startedAtMs: number | null;
  screenChangedAtMs: number | null;
  instantCount: number;
  plannedCount: number;
  incognitoShield?: boolean;
  shielded?: AtomicLiveShieldState | null;
  receipts?: AtomicLiveReceipt[];
}

export type AtomicLiveUtteranceResult =
  | { kind: "ignored" }
  | { kind: "control"; action: "pause" | "resume" | "stop"; snapshot: AtomicLiveSnapshot }
  | { kind: "instant"; label: string; durationMs?: number; point: { x: number; y: number } | null; snapshot: AtomicLiveSnapshot }
  | { kind: "refused"; reason: string; snapshot: AtomicLiveSnapshot }
  | { kind: "plan"; message: string; snapshot: AtomicLiveSnapshot };

export type AtomicLiveEvent =
  | { type: "pause"; reason?: "escape" | "hud" }
  | { type: "resume" }
  | { type: "stop" }
  | { type: "utterance"; text: string }
  | { type: "human" }
  | { type: "screen-changed" }
  | { type: "mic"; action: "mute" | "unmute" | "retry" }
  | { type: "barge-in" }
  | { type: "shield"; blocked: boolean; kind?: AtomicLiveShieldKind; reason?: string };

export interface AtomicLiveScreen { width: number; height: number }
export type AtomicLiveHudState = "off" | "active" | "paused" | "working";

/** window.ogb.atomicLive (electron/preload.cjs). */
export interface AtomicLiveBridge {
  show(payload: { botName: string; strings: AtomicLiveHudStrings }): Promise<AtomicLiveScreen>;
  hide(): Promise<void>;
  status(status: { state: AtomicLiveHudState; label: string; detail: string; shield?: AtomicLiveShieldKind | null; incognitoShield?: boolean; voiceMode?: "duplex" | "local" | "off"; speaking?: boolean; receipts?: AtomicLiveReceipt[] }): Promise<void>;
  point(point: { x: number; y: number; label: string }): Promise<void>;
  botActed(): Promise<void>;
  screen(): Promise<AtomicLiveScreen>;
  /** What the HUD's mic shows; absent in builds without hands-free voice. */
  mic?(view: AtomicLiveMicView): Promise<void>;
  onEvent(cb: (event: AtomicLiveEvent) => void): () => void;
}

export interface AtomicLiveHudStrings {
  pause: string;
  resume: string;
  stop: string;
  placeholder: string;
  send: string;
  mute: string;
  unmute: string;
  retry: string;
  listening: string;
  muted: string;
  micPaused: string;
  micDenied: string;
  micUnavailable: string;
  incognitoShield?: string;
  duplex?: string;
  localVoice?: string;
  bargeIn?: string;
  speaking?: string;
  /** Short status words on the HUD pill (optional: the HUD has English defaults). */
  statusListening?: string;
  statusHearing?: string;
  statusThinking?: string;
  statusPaused?: string;
  statusMuted?: string;
  statusMicOff?: string;
}

export interface AtomicLiveText {
  hud: AtomicLiveHudStrings;
  ready: string;
  paused: string;
  tookOver: string;
  working: (bot: string) => string;
  failed: string;
}

type ApiFn = <T>(path: string, init?: RequestInit) => Promise<T>;

export function atomicLiveApi(api: ApiFn) {
  const post = <T>(action: string, body: unknown = {}) =>
    api<T>("/api/atomic-live/" + action, { method: "POST", body: JSON.stringify(body) });
  return {
    snapshot: () => api<AtomicLiveSnapshot>("/api/atomic-live"),
    start: (botId: string) => post<AtomicLiveSnapshot>("start", { botId }),
    stop: () => post<AtomicLiveSnapshot>("stop"),
    pause: (reason: "escape" | "hud" | "voice") => post<AtomicLiveSnapshot>("pause", { reason }),
    resume: () => post<AtomicLiveSnapshot>("resume"),
    humanInput: () => post<AtomicLiveSnapshot>("human-input"),
    screenChanged: () => post<AtomicLiveSnapshot>("screen-changed"),
    shield: (payload: { incognitoShield?: boolean; blocked?: boolean; kind?: AtomicLiveShieldKind; reason?: string }) => post<AtomicLiveSnapshot>("shield", payload),
    utterance: (botId: string, text: string, screen: AtomicLiveScreen | null) =>
      post<AtomicLiveUtteranceResult>("utterance", { botId, text, screen }),
  };
}
export type AtomicLiveApi = ReturnType<typeof atomicLiveApi>;

export interface AtomicLiveDriverDeps {
  api: AtomicLiveApi;
  bridge: AtomicLiveBridge;
  botId: string;
  botName: string;
  text: AtomicLiveText;
  /** Hand a request to the bot as a normal message. */
  send(message: string): void;
  /** Stop the bot's running turn. */
  interrupt(): void;
  /** Every change of the driver's view, for the toggle button. */
  onChange?(view: AtomicLiveView): void;
  /** Atomic's speech helper for hands-free voice; without it the HUD is text only. */
  speech?: AtomicLiveSpeechBridge | null;
  /** Opt-in cross-platform cloud voice controller (e.g., Gemini Live WebRTC). Runs even when on-device speech is unavailable. */
  cloudVoice?: (deps: { onChange(view: AtomicLiveMicView): void; onSpeakingChange(speaking: boolean): void }) => AtomicLiveVoice | DuplexVoiceAdapter;
  /** Test hook: build the voice controller. */
  createVoice?: typeof createAtomicLiveVoice;
}

export interface AtomicLiveView { botId: string; state: AtomicLiveHudState; detail: string }

export interface AtomicLiveDriver {
  readonly botId: string;
  view(): AtomicLiveView;
  start(): Promise<void>;
  stop(): Promise<void>;
  handle(event: AtomicLiveEvent): Promise<void>;
  /** The bot's turn started or ended (store's bot.busy). */
  botBusy(busy: boolean): void;
}

function message(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function createAtomicLiveDriver(deps: AtomicLiveDriverDeps): AtomicLiveDriver {
  const { api, bridge, botId, botName, text } = deps;
  let state: AtomicLiveHudState = "off";
  let detail = "";
  let shield: AtomicLiveShieldKind | null = null;
  let receipts: AtomicLiveReceipt[] = [];
  let speaking = false;
  const voiceMode: "duplex" | "local" | "off" = deps.cloudVoice ? "duplex" : deps.speech ? "local" : "off";
  let screen: AtomicLiveScreen | null = null;
  let unsubscribe: (() => void) | null = null;
  let waitingOnBot = false;
  let stopped = false;
  let voice: (AtomicLiveVoice & Partial<Pick<DuplexVoiceAdapter, "bargeIn">>) | null = null;

  function show(next: AtomicLiveHudState, nextDetail: string) {
    state = next;
    detail = nextDetail;
    voice?.setSession(next);
    deps.onChange?.({ botId, state, detail });
    if (next !== "off") void bridge.status({ state: next, label: botName, detail: nextDetail, shield, voiceMode, speaking, receipts: receipts.slice(-3) }).catch(() => {});
  }

  function fromSnapshot(snapshot: AtomicLiveSnapshot, nextDetail: string) {
    shield = snapshot.shielded?.kind ?? null;
    if (Array.isArray(snapshot.receipts)) receipts = snapshot.receipts;
    if (snapshot.state === "off") return void finish(false);
    show(snapshot.state === "paused" ? "paused" : waitingOnBot ? "working" : "active", nextDetail);
  }

  async function finish(callServer: boolean) {
    if (stopped) return;
    stopped = true;
    voice?.stop();
    voice = null;
    unsubscribe?.();
    unsubscribe = null;
    if (waitingOnBot) deps.interrupt();
    waitingOnBot = false;
    show("off", "");
    await Promise.allSettled([callServer ? api.stop() : Promise.resolve(), bridge.hide()]);
  }

  async function utterance(said: string) {
    show("working", said.length > 60 ? said.slice(0, 57) + "..." : said);
    void bridge.botActed().catch(() => {});
    const result = await api.utterance(botId, said, screen);
    switch (result.kind) {
      case "ignored":
        return show(state === "working" ? "active" : state, "");
      case "control":
        if (result.action === "stop") return finish(false);
        return fromSnapshot(result.snapshot, result.action === "pause" ? text.paused : text.ready);
      case "refused":
        return fromSnapshot(result.snapshot, result.reason);
      case "instant": {
        if (result.point) void bridge.point({ ...result.point, label: result.label }).catch(() => {});
        const timed = typeof result.durationMs === "number" ? `${result.label} · ${result.durationMs} ms` : result.label;
        return fromSnapshot(result.snapshot, timed);
      }
      case "plan":
        waitingOnBot = true;
        deps.send(result.message);
        return fromSnapshot(result.snapshot, text.working(botName));
    }
  }

  function startVoice() {
    if (!bridge.mic || stopped) return;
    const onChange = (view: AtomicLiveMicView) => void bridge.mic?.(view).catch(() => {});
    if (deps.cloudVoice) {
      voice = deps.cloudVoice({
        onChange,
        onSpeakingChange: (nextSpeaking) => {
          if (stopped || speaking === nextSpeaking) return;
          speaking = nextSpeaking;
          if (state !== "off") {
            void bridge.status({ state, label: botName, detail, shield, voiceMode, speaking, receipts: receipts.slice(-3) }).catch(() => {});
          }
        },
      });
    } else {
      if (!deps.speech) return;
      voice = (deps.createVoice ?? createAtomicLiveVoice)({
        speech: deps.speech,
        submit: (said) => void driver.handle({ type: "utterance", text: said }),
        onChange,
      });
    }
    voice.setSession(state);
    voice.start();
  }

  const driver: AtomicLiveDriver = {
    botId,
    view: () => ({ botId, state, detail }),
    async start() {
      const snapshot = await api.start(botId);
      screen = await bridge.show({ botName, strings: text.hud }).catch(() => null);
      unsubscribe = bridge.onEvent((event) => void driver.handle(event));
      fromSnapshot(snapshot, text.ready);
      startVoice();
    },
    stop: () => finish(true),
    async handle(event) {
      if (stopped) return;
      try {
        switch (event.type) {
          case "stop":
            return await finish(true);
          case "pause":
            // A pause also stops the bot's running turn: its hands come off now.
            if (waitingOnBot) deps.interrupt();
            waitingOnBot = false;
            return fromSnapshot(await api.pause(event.reason ?? "hud"), text.paused);
          case "resume":
            return fromSnapshot(await api.resume(), text.ready);
          case "human":
            return fromSnapshot(await api.humanInput(), text.tookOver);
          case "screen-changed":
            await api.screenChanged();
            return;
          case "shield": {
            if (event.blocked && waitingOnBot) {
              deps.interrupt();
              waitingOnBot = false;
            }
            const snap = await api.shield({ blocked: event.blocked, kind: event.kind, reason: event.reason });
            return fromSnapshot(snap, snap.shielded ? snap.shielded.reason : snap.state === "paused" ? text.paused : text.ready);
          }
          case "utterance":
            return await utterance(event.text);
          case "barge-in":
            speaking = false;
            voice?.bargeIn?.();
            if (waitingOnBot) {
              deps.interrupt();
              waitingOnBot = false;
            }
            show(state === "paused" ? "paused" : "active", text.ready);
            return;
          case "mic":
            if (event.action === "mute") voice?.mute();
            else if (event.action === "unmute") voice?.unmute();
            else voice?.retry();
            return;
        }
      } catch (error) {
        show(state === "off" ? "off" : state === "working" && !waitingOnBot ? "active" : state, message(error, text.failed));
      }
    },
    botBusy(busy) {
      if (stopped) return;
      if (busy && waitingOnBot && state !== "working" && state !== "paused") show("working", detail);
      if (!busy && waitingOnBot) {
        waitingOnBot = false;
        if (state === "working") show("active", text.ready);
      }
    },
  };
  return driver;
}

// One session for the whole app: there is one screen.
let active: AtomicLiveDriver | null = null;
const listeners = new Set<() => void>();
let version = 0;

export function activeAtomicLive(): AtomicLiveDriver | null {
  return active;
}
export function atomicLiveVersion(): number {
  return version;
}
export function subscribeAtomicLive(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
function changed() {
  version++;
  for (const cb of listeners) cb();
}

/** Turn Atomic Live on for one bot (ending any other session first). */
export async function startAtomicLive(deps: AtomicLiveDriverDeps): Promise<AtomicLiveDriver> {
  if (active) await stopAtomicLive();
  const driver = createAtomicLiveDriver({
    ...deps,
    onChange: (view) => {
      deps.onChange?.(view);
      if (view.state === "off" && active === driver) active = null;
      changed();
    },
  });
  active = driver;
  try {
    await driver.start();
  } catch (error) {
    active = null;
    await driver.stop().catch(() => {});
    changed();
    throw error;
  }
  changed();
  return driver;
}

export async function stopAtomicLive(): Promise<void> {
  const driver = active;
  active = null;
  if (driver) await driver.stop();
  changed();
}
