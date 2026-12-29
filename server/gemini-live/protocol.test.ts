import { describe, expect, it, vi } from "vitest";
import {
  buildLiveSessionPayload,
  createGeminiLiveSession,
  DEFAULT_GEMINI_LIVE_MODEL,
  GeminiLiveApiError,
  resolveGeminiApiKey,
  revokeGeminiAuthToken,
} from "./protocol.ts";

describe("server/gemini-live/protocol", () => {
  it("resolves GEMINI_API_KEY then GOOGLE_API_KEY and ignores blank values", () => {
    expect(resolveGeminiApiKey({ GEMINI_API_KEY: "  ", GOOGLE_API_KEY: "goog-123" })).toBe("goog-123");
    expect(resolveGeminiApiKey({ GEMINI_API_KEY: "gem-456", GOOGLE_API_KEY: "goog-123" })).toBe("gem-456");
    expect(resolveGeminiApiKey({ GEMINI_API_KEY: "", GOOGLE_API_KEY: "   " })).toBeNull();
  });

  it("builds Live Interactions payload with store:false, no grounding, array speech_config, and Atomic tools", () => {
    const duplex = buildLiveSessionPayload({ botName: "Chibi" });
    expect(duplex.model).toBe(DEFAULT_GEMINI_LIVE_MODEL);
    expect(duplex.store).toBe(false);
    expect(duplex.generation_config.thinking_level).toBe("low");
    expect(Array.isArray(duplex.generation_config.speech_config)).toBe(true);
    expect(duplex.generation_config.speech_config[0]).toEqual({ voice: "Fola", language: "en-US" });
    expect(duplex.tools.map((t) => t.name)).toEqual(["delegate_to_bot", "control_voice_session"]);
    expect(JSON.stringify(duplex.tools)).not.toContain("google_search");

    const live1 = buildLiveSessionPayload({ botName: "Chibi", model: "gemini-live-1", language: "es-ES" });
    expect(live1.model).toBe("gemini-live-1");
    expect(live1.store).toBe(false);
    expect(live1.generation_config.speech_config[0]?.language).toBe("es-ES");

    const fallback = buildLiveSessionPayload({ botName: "Chibi", model: "invalid-model" });
    expect(fallback.model).toBe("gemini-live-duplex-1");
  });

  it("creates a Live Interactions session, mints an ephemeral auth_token, and never leaks the API key", async () => {
    const secretKey = "AIzaSy-SUPER-SECRET-TEST-KEY";
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.endsWith("/interactions")) {
        return new Response(JSON.stringify({ id: "int_abc123" }), { status: 200 });
      }
      if (url.endsWith("/interactions/int_abc123/auth_tokens")) {
        return new Response(
          JSON.stringify({ auth_token: "auth_tokens/ephemeral999", expires_at: "2026-12-19T18:30:00Z" }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    });

    const session = await createGeminiLiveSession(
      { botName: "Chibi", model: "gemini-live-duplex-1", apiKey: secretKey },
      fetchMock as unknown as typeof fetch,
    );

    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
    expect((calls[0]?.init?.headers as Record<string, string> | undefined)?.["x-goog-api-key"]).toBe(secretKey);
    const body0 = JSON.parse(String(calls[0]?.init?.body));
    expect(body0.store).toBe(false);
    expect(body0.model).toBe("gemini-live-duplex-1");
    expect(JSON.stringify(body0)).not.toContain("google_search");

    expect(calls[1]?.url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions/int_abc123/auth_tokens");
    expect(session).toEqual({
      interactionId: "int_abc123",
      authToken: "auth_tokens/ephemeral999",
      expiresAt: "2026-12-19T18:30:00Z",
      model: "gemini-live-duplex-1",
      webrtcUrl: "https://generativelanguage.googleapis.com/v1beta/interactions/int_abc123:webrtc",
      dataChannelLabel: "events",
      audioOnly: true,
      store: false,
      groundingEnabled: false,
    });
    expect(JSON.stringify(session)).not.toContain(secretKey);
  });

  it("redacts the API key if upstream Google error text echoes it", async () => {
    const secretKey = "AIzaSy-DO-NOT-LEAK";
    const fetchMock = vi.fn(async () => new Response(`bad key ${secretKey}`, { status: 401 }));
    await expect(
      createGeminiLiveSession({ botName: "Chibi", apiKey: secretKey }, fetchMock as unknown as typeof fetch),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(GeminiLiveApiError);
      expect((err as Error).message).not.toContain(secretKey);
      expect((err as Error).message).toContain("[REDACTED]");
      return true;
    });
  });

  it("revokes ephemeral tokens by stripping the auth_tokens/ prefix", async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method });
      return new Response(null, { status: 200 });
    });
    const ok = await revokeGeminiAuthToken("int_1", "auth_tokens/deadbeef", "secret", {
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(ok).toBe(true);
    expect(calls).toEqual([
      {
        url: "https://generativelanguage.googleapis.com/v1beta/interactions/int_1/auth_tokens/deadbeef",
        method: "DELETE",
      },
    ]);
  });
});
