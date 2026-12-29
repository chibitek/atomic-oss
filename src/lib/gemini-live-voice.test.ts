import { afterEach, describe, expect, it, vi } from "vitest";
import {
  geminiLiveVoiceActive,
  geminiLiveVoiceSupported,
  readGeminiLiveVoicePrefs,
  writeGeminiLiveVoicePrefs,
} from "./gemini-live-settings";
import { createGeminiLiveVoice, type GeminiLiveApiClient } from "./gemini-live-voice";
import type { AtomicLiveMicView } from "./atomic-live-voice";

function flush() {
  return new Promise((r) => setTimeout(r, 10));
}

function makeFakeWebRtc() {
  const sentMessages: Array<Record<string, unknown>> = [];
  const audioTracks = [{ enabled: true, stop: vi.fn() }];
  const stream = {
    getAudioTracks: () => audioTracks,
    getTracks: () => audioTracks,
  } as unknown as MediaStream;

  const peers: Array<{
    channel: {
      readyState: string;
      send: ReturnType<typeof vi.fn>;
      close: ReturnType<typeof vi.fn>;
      onopen: (() => void) | null;
      onclose: (() => void) | null;
      onmessage: ((ev: { data: string }) => void) | null;
    };
    peer: {
      iceGatheringState: string;
      localDescription: { sdp: string } | null;
      ontrack: ((ev: { streams: unknown[] }) => void) | null;
      addTrack: ReturnType<typeof vi.fn>;
      createDataChannel: ReturnType<typeof vi.fn>;
      createOffer: ReturnType<typeof vi.fn>;
      setLocalDescription: ReturnType<typeof vi.fn>;
      setRemoteDescription: ReturnType<typeof vi.fn>;
      close: ReturnType<typeof vi.fn>;
    };
  }> = [];

  const createPeerConnection = () => {
    const channel = {
      readyState: "open",
      send: vi.fn((raw: string) => {
        sentMessages.push(JSON.parse(raw) as Record<string, unknown>);
      }),
      close: vi.fn(() => {
        channel.readyState = "closed";
      }),
      onopen: null as (() => void) | null,
      onclose: null as (() => void) | null,
      onmessage: null as ((ev: { data: string }) => void) | null,
    };
    const peer = {
      iceGatheringState: "complete",
      localDescription: { sdp: "v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\n" },
      ontrack: null as ((ev: { streams: unknown[] }) => void) | null,
      addTrack: vi.fn(),
      createDataChannel: vi.fn(() => channel),
      createOffer: vi.fn(async () => ({ type: "offer", sdp: "v=0-offer" })),
      setLocalDescription: vi.fn(async () => {}),
      setRemoteDescription: vi.fn(async () => {}),
      close: vi.fn(),
    };
    peers.push({ channel, peer });
    return peer as unknown as RTCPeerConnection;
  };

  const audioEl = { srcObject: null as unknown, play: vi.fn(async () => {}) };
  return { stream, audioTracks, peers, sentMessages, createPeerConnection, audioEl };
}

describe("Gemini Live voice settings (opt-in default-off & cross-platform)", () => {
  afterEach(() => {
    writeGeminiLiveVoicePrefs({ enabled: false, model: "gemini-live-duplex-1" });
  });

  it("defaults to OFF with gemini-live-duplex-1", () => {
    const prefs = readGeminiLiveVoicePrefs();
    expect(prefs).toEqual({ enabled: false, model: "gemini-live-duplex-1" });
    expect(geminiLiveVoiceActive(prefs, { platform: "darwin", hasWebRtc: true })).toBe(false);
    expect(geminiLiveVoiceActive(prefs, { platform: "win32", hasWebRtc: true })).toBe(false);
    expect(geminiLiveVoiceActive(prefs, { platform: "linux", hasWebRtc: true })).toBe(false);
  });

  it("is available across macOS, Windows, and Linux once explicitly opted in", () => {
    const enabled = writeGeminiLiveVoicePrefs({ enabled: true, model: "gemini-live-1" });
    expect(enabled).toEqual({ enabled: true, model: "gemini-live-1" });
    for (const platform of ["darwin", "win32", "linux"] as const) {
      expect(geminiLiveVoiceSupported({ platform, hasWebRtc: true })).toBe(true);
      expect(geminiLiveVoiceActive(enabled, { platform, hasWebRtc: true })).toBe(true);
    }
    expect(geminiLiveVoiceActive(enabled, { platform: "win32", hasWebRtc: false })).toBe(false);
  });
});

describe("createGeminiLiveVoice (WebRTC client)", () => {
  it("connects audio-only WebRTC with AEC, delegates tool calls, handles controls, reconnects, and tears down cleanly", async () => {
    const rtc = makeFakeWebRtc();
    const views: AtomicLiveMicView[] = [];
    const controls: string[] = [];
    const connections: boolean[] = [];
    const constraintsSeen: MediaStreamConstraints[] = [];
    const sdpRequests: Array<{ url: string; token: string | null; body: unknown }> = [];

    const api: GeminiLiveApiClient = {
      createSession: vi.fn(async () => ({
        interactionId: "int_live_1",
        authToken: "auth_tokens/ephemeral_tok",
        expiresAt: null,
        model: "gemini-live-duplex-1" as const,
        webrtcUrl: "https://generativelanguage.googleapis.com/v1beta/interactions/int_live_1:webrtc",
        dataChannelLabel: "events",
        audioOnly: true as const,
        store: false as const,
        groundingEnabled: false as const,
      })),
      revokeSession: vi.fn(async () => {}),
      delegate: vi.fn(async ({ request }) => ({
        delegationId: "del_1",
        status: "completed" as const,
        reply: `Bot replied to: ${request}`,
      })),
      control: vi.fn(async ({ action }) => ({ ok: true, action })),
    };

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      sdpRequests.push({
        url: String(input),
        token: headers?.["x-goog-api-key"] ?? null,
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      return new Response(JSON.stringify({ answer_sdp: "v=0-answer" }), { status: 200 });
    });

    const voice = createGeminiLiveVoice({
      api,
      botId: "bot-a",
      model: "gemini-live-duplex-1",
      onChange: (v) => views.push(v),
      onControl: (a) => controls.push(a),
      onConnectionChange: (c) => connections.push(c),
      getUserMedia: async (c) => {
        constraintsSeen.push(c);
        return rtc.stream;
      },
      createPeerConnection: rtc.createPeerConnection,
      createAudioElement: () => rtc.audioEl as unknown as HTMLAudioElement,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    voice.start();
    await flush();

    // Audio-only with echoCancellation, noiseSuppression, autoGainControl
    expect(constraintsSeen[0]).toEqual({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    expect(sdpRequests).toHaveLength(1);
    expect(sdpRequests[0]?.token).toBe("auth_tokens/ephemeral_tok");
    expect(connections).toContain(true);

    // Remote audio track attaches to <audio> so Atomic Live speaks replies back
    const remoteStream = { id: "remote-audio" };
    rtc.peers[0]?.peer.ontrack?.({ streams: [remoteStream] });
    expect(rtc.audioEl.srcObject).toBe(remoteStream);
    expect(rtc.audioEl.play).toHaveBeenCalled();

    // Transcript updates HUD heard text
    rtc.peers[0]?.channel.onmessage?.({
      data: JSON.stringify({
        event_type: "output.transcript.start",
        transcript_id: "t1",
        source: "user",
      }),
    });
    rtc.peers[0]?.channel.onmessage?.({
      data: JSON.stringify({
        event_type: "output.transcript.delta",
        transcript_id: "t1",
        source: "user",
        text: "check my inbox",
      }),
    });
    expect(views.at(-1)).toEqual({ mic: "hearing", heard: "check my inbox" });

    // Tool call: delegate_to_bot
    rtc.peers[0]?.channel.onmessage?.({
      data: JSON.stringify({
        event_type: "function_call",
        call_id: "call_1",
        name: "delegate_to_bot",
        arguments: { request: "check my inbox" },
      }),
    });
    await flush();
    expect(api.delegate).toHaveBeenCalledWith({ botId: "bot-a", request: "check my inbox", threadId: undefined });
    expect(rtc.sentMessages).toContainEqual({
      event_type: "function_result",
      call_id: "call_1",
      name: "delegate_to_bot",
      is_error: false,
      result: { delegationId: "del_1", status: "completed", reply: "Bot replied to: check my inbox" },
    });

    // Tool call: control_voice_session ("wait")
    rtc.peers[0]?.channel.onmessage?.({
      data: JSON.stringify({
        event_type: "function_call",
        call_id: "call_2",
        name: "control_voice_session",
        arguments: { action: "wait" },
      }),
    });
    await flush();
    expect(api.control).toHaveBeenCalledWith({ action: "wait", botId: "bot-a" });
    expect(controls).toEqual(["wait"]);

    // Soft-mute via track.enabled (never sending input.audio.stop)
    voice.mute();
    expect(rtc.audioTracks[0]?.enabled).toBe(false);
    voice.unmute();
    expect(rtc.audioTracks[0]?.enabled).toBe(true);
    expect(rtc.sentMessages.some((m) => m.event_type === "input.audio.stop")).toBe(false);

    // Server reconnection keeps MediaStream tracks alive and re-negotiates :webrtc
    rtc.peers[0]?.channel.onmessage?.({
      data: JSON.stringify({ event_type: "interaction.requires_reconnection" }),
    });
    await flush();
    expect(rtc.peers).toHaveLength(2);
    expect(sdpRequests).toHaveLength(2);
    expect(rtc.audioTracks[0]?.stop).not.toHaveBeenCalled();

    // Clean teardown stops tracks, completes interaction, and revokes ephemeral token
    voice.stop();
    await flush();
    expect(rtc.sentMessages).toContainEqual({ event_type: "interaction.complete" });
    expect(rtc.audioTracks[0]?.stop).toHaveBeenCalled();
    expect(rtc.audioEl.srcObject).toBeNull();
    expect(api.revokeSession).toHaveBeenCalledWith({
      interactionId: "int_live_1",
      authToken: "auth_tokens/ephemeral_tok",
    });
  });
});

describe("DuplexVoiceAdapter seam (providerId, speaking, bargeIn)", () => {
  it("exposes providerId gemini-live-duplex-1 and supports bargeIn interrupt", () => {
    const onSpeakingChange = vi.fn();
    const voice = createGeminiLiveVoice({
      api: {
        createSession: vi.fn(),
        revokeSession: vi.fn(),
        delegate: vi.fn(),
        control: vi.fn(),
      },
      botId: "bot-1",
      model: "gemini-live-duplex-1",
      onChange: vi.fn(),
      onSpeakingChange,
    });
    expect(voice.providerId).toBe("gemini-live-duplex-1");
    expect(voice.isSpeaking()).toBe(false);
    voice.bargeIn();
    expect(voice.isSpeaking()).toBe(false);
  });
});
