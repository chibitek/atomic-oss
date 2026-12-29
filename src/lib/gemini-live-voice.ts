// Cross-platform WebRTC voice client for Google Live Interactions API (v1beta).
// Supports gemini-live-duplex-1 (full-duplex English default) and gemini-live-1
// across macOS, Windows, and Linux in Electron using Chromium's native WebRTC
// stack (Opus RTP, echoCancellation, noiseSuppression, autoGainControl) and
// the "events" RTCDataChannel.
//
// Security: never receives or stores GEMINI_API_KEY. Connects to Google using
// only the short-lived, interaction-scoped auth_token minted by Atomic's server.
import type { AtomicLiveHudState } from "./atomic-live";
import type { AtomicLiveMicState, AtomicLiveMicView } from "./atomic-live-voice";
import type { DuplexVoiceAdapter } from "./duplex-voice";
import type { GeminiLiveModel } from "./gemini-live-settings";

export interface GeminiLiveSessionInfo {
  interactionId: string;
  authToken: string;
  expiresAt: string | null;
  model: GeminiLiveModel;
  webrtcUrl: string;
  dataChannelLabel: string;
  audioOnly: true;
  store: false;
  groundingEnabled: false;
}

export interface GeminiLiveDelegationResponse {
  delegationId: string;
  status: "in_progress" | "completed" | "failed";
  reply: string | null;
  message?: string;
  error?: string;
}

export interface GeminiLiveControlResponse {
  ok: boolean;
  action: "stop" | "pause" | "wait" | "resume";
}

export interface GeminiLiveApiClient {
  createSession(input: { botId: string; model: GeminiLiveModel }): Promise<GeminiLiveSessionInfo>;
  revokeSession(input: { interactionId: string; authToken: string }): Promise<void>;
  delegate(input: { botId: string; request: string; threadId?: string }): Promise<GeminiLiveDelegationResponse>;
  control(input: { action: "stop" | "pause" | "wait" | "resume"; botId: string }): Promise<GeminiLiveControlResponse>;
}

export interface GeminiLiveVoiceDeps {
  api: GeminiLiveApiClient;
  botId: string;
  model: GeminiLiveModel;
  threadId?: string;
  onChange(view: AtomicLiveMicView): void;
  /** Called when Gemini invokes control_voice_session so Atomic Live stops/pauses/resumes locally. */
  onControl?: (action: "stop" | "pause" | "wait" | "resume") => void;
  /** Optional connection state callback for live recording/connected indicators. */
  onConnectionChange?: (connected: boolean) => void;
  onSpeakingChange?: (speaking: boolean) => void;
  /** Injectable browser APIs for deterministic unit testing. */
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  createPeerConnection?: () => RTCPeerConnection;
  createAudioElement?: () => HTMLAudioElement;
  fetchImpl?: typeof fetch;
  iceGatherTimeoutMs?: number;
}

type ApiFn = <T>(path: string, init?: RequestInit) => Promise<T>;

export function createGeminiLiveApiClient(api: ApiFn): GeminiLiveApiClient {
  const post = <T>(path: string, body: unknown) =>
    api<T>(path, { method: "POST", body: JSON.stringify(body) });
  return {
    createSession: (input) => post<GeminiLiveSessionInfo>("/api/gemini-live/session", input),
    revokeSession: (input) =>
      post<{ ok: boolean }>("/api/gemini-live/session/revoke", input).then(() => undefined),
    delegate: (input) => post<GeminiLiveDelegationResponse>("/api/gemini-live/delegate", input),
    control: (input) => post<GeminiLiveControlResponse>("/api/gemini-live/control", input),
  };
}

interface DataChannelEvent {
  event_type?: string;
  call_id?: string;
  name?: string;
  arguments?: Record<string, unknown> | string;
  transcript_id?: string;
  source?: string;
  transcription_type?: string;
  text?: string;
  error?: { code?: string; message?: string };
}

function parseToolArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

async function waitForIceGathering(pc: RTCPeerConnection, timeoutMs: number): Promise<void> {
  if (pc.iceGatheringState === "complete") return;
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      pc.removeEventListener?.("icegatheringstatechange", onState);
      resolve();
    };
    const onState = () => {
      if (pc.iceGatheringState === "complete") finish();
    };
    const timer = setTimeout(finish, timeoutMs);
    pc.addEventListener?.("icegatheringstatechange", onState);
  });
}

const MAX_HEARD_CHARS = 200;

export function createGeminiLiveVoice(deps: GeminiLiveVoiceDeps): DuplexVoiceAdapter {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const iceGatherTimeoutMs = deps.iceGatherTimeoutMs ?? 2_500;
  let started = false;
  let muted = false;
  let sessionState: AtomicLiveHudState = "active";
  let blocked: "denied" | "unavailable" | null = null;
  let connected = false;
  let speaking = false;
  let heard = "";
  let shown = "";

  let liveSession: GeminiLiveSessionInfo | null = null;
  let mediaStream: MediaStream | null = null;
  let pc: RTCPeerConnection | null = null;
  let dataChannel: RTCDataChannel | null = null;
  let audioEl: HTMLAudioElement | null = null;
  const transcripts = new Map<string, string>();
  let reconnecting = false;

  function view(): AtomicLiveMicView {
    if (!started) return { mic: "off", heard: "" };
    if (blocked) return { mic: blocked, heard: "" };
    if (muted) return { mic: "muted", heard: "" };
    if (sessionState !== "active" && sessionState !== "working") return { mic: "paused", heard: "" };
    const mic: AtomicLiveMicState = heard ? "hearing" : "listening";
    return { mic, heard };
  }

  function notify() {
    const next = view();
    const key = next.mic + "\n" + next.heard;
    if (key === shown) return;
    shown = key;
    deps.onChange(next);
  }

  function setConnected(next: boolean) {
    if (connected === next) return;
    connected = next;
    if (!next) setSpeaking(false);
    deps.onConnectionChange?.(next);
  }

  function setSpeaking(next: boolean) {
    if (speaking === next) return;
    speaking = next;
    deps.onSpeakingChange?.(next);
  }

  function applyTrackMuteState() {
    if (!mediaStream) return;
    const allowMic = started && !muted && (sessionState === "active" || sessionState === "working");
    for (const track of mediaStream.getAudioTracks()) {
      track.enabled = allowMic;
    }
  }

  function sendChannelEvent(payload: Record<string, unknown>) {
    if (!dataChannel || dataChannel.readyState !== "open") return;
    try {
      dataChannel.send(JSON.stringify(payload));
    } catch {
      // Ignore send errors during teardown/reconnection.
    }
  }

  async function handleFunctionCall(event: DataChannelEvent) {
    const callId = typeof event.call_id === "string" ? event.call_id : "";
    const name = typeof event.name === "string" ? event.name : "";
    const args = parseToolArgs(event.arguments);
    if (!callId || !name) return;

    if (name === "delegate_to_bot") {
      const request = typeof args.request === "string" ? args.request.trim() : "";
      if (!request) {
        sendChannelEvent({
          event_type: "function_result",
          call_id: callId,
          name,
          is_error: true,
          result: { error: "request is required" },
        });
        return;
      }
      try {
        const result = await deps.api.delegate({
          botId: deps.botId,
          request,
          threadId: deps.threadId,
        });
        sendChannelEvent({
          event_type: "function_result",
          call_id: callId,
          name,
          is_error: result.status === "failed",
          result,
        });
      } catch (error) {
        sendChannelEvent({
          event_type: "function_result",
          call_id: callId,
          name,
          is_error: true,
          result: { error: error instanceof Error ? error.message : "Delegation failed" },
        });
      }
      return;
    }

    if (name === "control_voice_session") {
      const rawAction = typeof args.action === "string" ? args.action.trim().toLowerCase() : "";
      const action =
        rawAction === "stop" || rawAction === "pause" || rawAction === "wait" || rawAction === "resume"
          ? rawAction
          : null;
      if (!action) {
        sendChannelEvent({
          event_type: "function_result",
          call_id: callId,
          name,
          is_error: true,
          result: { error: "Invalid control action" },
        });
        return;
      }
      try {
        const res = await deps.api.control({ action, botId: deps.botId });
        sendChannelEvent({
          event_type: "function_result",
          call_id: callId,
          name,
          is_error: false,
          result: res,
        });
        deps.onControl?.(action);
      } catch (error) {
        sendChannelEvent({
          event_type: "function_result",
          call_id: callId,
          name,
          is_error: true,
          result: { error: error instanceof Error ? error.message : "Control action failed" },
        });
      }
      return;
    }

    sendChannelEvent({
      event_type: "function_result",
      call_id: callId,
      name,
      is_error: true,
      result: { error: `Unsupported tool: ${name}` },
    });
  }

  function handleDataChannelMessage(raw: string) {
    let event: DataChannelEvent;
    try {
      event = JSON.parse(raw) as DataChannelEvent;
    } catch {
      return;
    }
    if (!event || typeof event !== "object") return;

    switch (event.event_type) {
      case "output.transcript.start":
        if (event.transcript_id) transcripts.set(event.transcript_id, "");
        if (event.source !== "user") setSpeaking(true);
        break;
      case "output.transcript.delta":
        if (event.transcript_id && typeof event.text === "string") {
          const next = ((transcripts.get(event.transcript_id) ?? "") + event.text).trim();
          transcripts.set(event.transcript_id, next);
          if (event.source === "user" && next) {
            if (speaking) setSpeaking(false);
            heard = next.slice(-MAX_HEARD_CHARS);
            notify();
          } else if (event.source !== "user" && next) {
            setSpeaking(true);
          }
        }
        break;
      case "output.transcript.stop":
        if (event.transcript_id) transcripts.delete(event.transcript_id);
        if (event.source === "user") {
          heard = "";
          notify();
        } else {
          setSpeaking(false);
        }
        break;
      case "function_call":
        void handleFunctionCall(event);
        break;
      case "interaction.requires_reconnection":
        if (started && liveSession && !reconnecting) {
          void reconnectWebRtc();
        }
        break;
      case "interaction.completed":
      case "interaction.cancelled":
        setConnected(false);
        break;
      default:
        // Ignore unrecognized or non-model step.* echoes per Google Live Interactions docs.
        break;
    }
  }

  function teardownPeerConnection() {
    try {
      dataChannel?.close();
    } catch {}
    dataChannel = null;
    try {
      pc?.close();
    } catch {}
    pc = null;
  }

  async function negotiateWebRtc(session: GeminiLiveSessionInfo, stream: MediaStream) {
    const peer = deps.createPeerConnection ? deps.createPeerConnection() : new RTCPeerConnection();
    pc = peer;

    for (const track of stream.getAudioTracks()) {
      peer.addTrack(track, stream);
    }

    if (!audioEl) {
      audioEl = deps.createAudioElement
        ? deps.createAudioElement()
        : typeof document !== "undefined"
          ? Object.assign(document.createElement("audio"), { autoplay: true })
          : null;
    }

    peer.ontrack = (event: RTCTrackEvent) => {
      if (!audioEl) return;
      const remoteStream = event.streams?.[0];
      if (remoteStream) {
        audioEl.srcObject = remoteStream;
        void audioEl.play?.().catch?.(() => {});
      }
    };

    const channel = peer.createDataChannel(session.dataChannelLabel || "events");
    dataChannel = channel;
    channel.onopen = () => {
      if (started) setConnected(true);
    };
    channel.onclose = () => {
      if (!reconnecting) setConnected(false);
    };
    channel.onmessage = (msg: MessageEvent) => {
      if (typeof msg.data === "string") handleDataChannelMessage(msg.data);
    };

    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    await waitForIceGathering(peer, iceGatherTimeoutMs);

    const localSdp = peer.localDescription?.sdp ?? offer.sdp ?? "";
    const answerRes = await fetchImpl(session.webrtcUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": session.authToken,
      },
      body: JSON.stringify({ offer_sdp: localSdp }),
    });

    if (!answerRes.ok) {
      throw new Error(`WebRTC SDP exchange failed (HTTP ${answerRes.status})`);
    }
    const answerData = (await answerRes.json()) as { answer_sdp?: unknown };
    if (typeof answerData.answer_sdp !== "string" || !answerData.answer_sdp.trim()) {
      throw new Error("WebRTC SDP exchange returned no answer_sdp");
    }

    await peer.setRemoteDescription({ type: "answer", sdp: answerData.answer_sdp });
  }

  async function reconnectWebRtc() {
    if (!started || !liveSession || !mediaStream) return;
    reconnecting = true;
    try {
      teardownPeerConnection();
      await negotiateWebRtc(liveSession, mediaStream);
    } catch {
      blocked = "unavailable";
      setConnected(false);
      notify();
    } finally {
      reconnecting = false;
    }
  }

  async function connect() {
    blocked = null;
    notify();
    try {
      const getUserMedia =
        deps.getUserMedia ??
        ((constraints: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(constraints));
      mediaStream = await getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      if (!started) {
        for (const track of mediaStream.getTracks()) track.stop();
        mediaStream = null;
        return;
      }
      applyTrackMuteState();

      const session = await deps.api.createSession({ botId: deps.botId, model: deps.model });
      if (!started) {
        void deps.api.revokeSession({ interactionId: session.interactionId, authToken: session.authToken }).catch(() => {});
        return;
      }
      liveSession = session;
      await negotiateWebRtc(session, mediaStream);
      if (started) {
        setConnected(true);
        notify();
      }
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      blocked = name === "NotAllowedError" || name === "PermissionDeniedError" ? "denied" : "unavailable";
      setConnected(false);
      notify();
    }
  }

  return {
    providerId: "gemini-live-duplex-1",
    isSpeaking() {
      return speaking;
    },
    bargeIn() {
      if (!started) return;
      setSpeaking(false);
      if (audioEl) {
        try {
          audioEl.muted = true;
          setTimeout(() => {
            if (audioEl && started) audioEl.muted = false;
          }, 250);
        } catch {}
      }
      sendChannelEvent({ event_type: "input.audio.interrupt" });
    },
    start() {
      if (started) return;
      started = true;
      void connect();
    },
    stop() {
      if (!started) return;
      started = false;
      heard = "";
      transcripts.clear();
      // Request clean server-side completion so duration billing stops immediately.
      sendChannelEvent({ event_type: "interaction.complete" });
      teardownPeerConnection();
      if (mediaStream) {
        for (const track of mediaStream.getTracks()) track.stop();
        mediaStream = null;
      }
      if (audioEl) {
        audioEl.srcObject = null;
        audioEl = null;
      }
      if (liveSession) {
        const toRevoke = liveSession;
        liveSession = null;
        void deps.api
          .revokeSession({ interactionId: toRevoke.interactionId, authToken: toRevoke.authToken })
          .catch(() => {});
      }
      setConnected(false);
      notify();
    },
    setSession(next) {
      sessionState = next;
      if (next !== "active" && next !== "working") heard = "";
      applyTrackMuteState();
      notify();
    },
    mute() {
      muted = true;
      heard = "";
      applyTrackMuteState();
      notify();
    },
    unmute() {
      muted = false;
      applyTrackMuteState();
      notify();
    },
    retry() {
      if (!started) return;
      blocked = null;
      teardownPeerConnection();
      void connect();
    },
    view,
  };
}
