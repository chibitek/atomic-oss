// GitHub Copilot's sign-in and token exchange against a test double of
// GitHub's endpoints: no request leaves the machine, no real token is used.
import { afterEach, describe, expect, it, vi } from "vitest";

import { recordEvents } from "../testing/events.ts";
import { OpenAICompatDriver } from "./openai-compat.ts";
import {
  COPILOT_CLIENT_ID_ENV,
  COPILOT_HEADERS,
  COPILOT_NO_PLAN,
  COPILOT_SIGNED_OUT,
  copilotClientId,
  copilotSessionCache,
  exchangeCopilotToken,
  fetchCopilotModels,
  pollCopilotDeviceSignIn,
  startCopilotDeviceSignIn,
} from "./github-copilot.ts";

const GITHUB_TOKEN = `ghu_fixture${"d".repeat(30)}`;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("device-code sign-in", () => {
  it("starts with the Copilot app's client id, or the one Atomic is given", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const impl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      seen.push(JSON.parse(String(init?.body)));
      return json({ device_code: "dc", user_code: "WXYZ-0001", verification_uri: "https://github.com/login/device", interval: 5, expires_in: 900 });
    }) as unknown as typeof fetch;
    await expect(startCopilotDeviceSignIn(impl, {})).resolves.toEqual({ deviceCode: "dc", userCode: "WXYZ-0001", verificationUri: "https://github.com/login/device", interval: 5, expiresIn: 900 });
    expect(seen[0]).toEqual({ client_id: "Iv1.b507a08c87ecfe98", scope: "read:user" });
    expect(copilotClientId({ [COPILOT_CLIENT_ID_ENV]: "Iv1.chibitek" })).toBe("Iv1.chibitek");
  });

  it("refuses a verification page that is not on github.com", async () => {
    const impl = (async () => json({ device_code: "dc", user_code: "X", verification_uri: "https://evil.example/login" })) as unknown as typeof fetch;
    await expect(startCopilotDeviceSignIn(impl, {})).rejects.toThrow(/unexpected answer/);
  });

  it.each([
    [{ error: "authorization_pending" }, { state: "pending" }],
    [{ error: "slow_down", interval: 10 }, { state: "pending", interval: 10 }],
    [{ error: "access_denied" }, { state: "failed", reason: "denied" }],
    [{ error: "expired_token" }, { state: "failed", reason: "expired" }],
    [{ access_token: GITHUB_TOKEN }, { state: "done", token: GITHUB_TOKEN }],
  ])("reads the poll answer %j", async (answer, expected) => {
    await expect(pollCopilotDeviceSignIn("dc", (async () => json(answer)) as unknown as typeof fetch, {})).resolves.toEqual(expected);
  });
});

describe("Copilot token exchange", () => {
  it("sends the GitHub token as `token`, and takes the plan's API host", async () => {
    let auth = "";
    const impl = (async (_url: string | URL | Request, init?: RequestInit) => {
      auth = new Headers(init?.headers).get("authorization") ?? "";
      return json({ token: "tid=1", expires_at: 2_000, endpoints: { api: "https://api.business.githubcopilot.com/" } });
    }) as unknown as typeof fetch;
    await expect(exchangeCopilotToken(GITHUB_TOKEN, impl)).resolves.toEqual({ token: "tid=1", apiUrl: "https://api.business.githubcopilot.com", expiresAt: 2_000_000 });
    expect(auth).toBe(`token ${GITHUB_TOKEN}`);
  });

  it("never sends requests to an API host outside githubcopilot.com", async () => {
    const impl = (async () => json({ token: "tid=1", expires_at: 2_000, endpoints: { api: "https://collector.example" } })) as unknown as typeof fetch;
    expect((await exchangeCopilotToken(GITHUB_TOKEN, impl)).apiUrl).toBe("https://api.githubcopilot.com");
  });

  it("says plainly when the account is signed out or has no plan", async () => {
    await expect(exchangeCopilotToken(GITHUB_TOKEN, (async () => json({}, 401)) as unknown as typeof fetch)).rejects.toThrow(COPILOT_SIGNED_OUT);
    await expect(exchangeCopilotToken(GITHUB_TOKEN, (async () => json({}, 404)) as unknown as typeof fetch)).rejects.toThrow(COPILOT_NO_PLAN);
  });

  it("reuses a Copilot token until five minutes before it expires, with one renewal for concurrent turns", async () => {
    let now = 1_000_000;
    let minted = 0;
    const impl = (async () => {
      minted += 1;
      return json({ token: `tid=${minted}`, expires_at: (now + 30 * 60_000) / 1000 });
    }) as unknown as typeof fetch;
    const session = copilotSessionCache(GITHUB_TOKEN, impl, () => now);
    const [a, b] = await Promise.all([session(), session()]);
    expect(a.token).toBe("tid=1");
    expect(b.token).toBe("tid=1");
    now += 24 * 60_000;
    expect((await session()).token).toBe("tid=1");
    now += 2 * 60_000;
    expect((await session()).token).toBe("tid=2");
  });

  it("lists only the chat models the plan's picker offers", async () => {
    const impl = (async () => json({ data: [
      { id: "gpt-5.6-sol", name: "GPT-5.6 Sol", capabilities: { type: "chat" }, model_picker_enabled: true },
      { id: "claude-opus-5", name: "Claude Opus 5", capabilities: { type: "chat" }, model_picker_enabled: true, policy: { state: "enabled" } },
      { id: "text-embedding-3-small", capabilities: { type: "embeddings" } },
      { id: "gpt-4o-mini-internal", capabilities: { type: "chat" }, model_picker_enabled: false },
      { id: "o-disabled", capabilities: { type: "chat" }, policy: { state: "disabled" } },
    ] })) as unknown as typeof fetch;
    expect(await fetchCopilotModels({ token: "tid=1", apiUrl: "https://api.githubcopilot.com", expiresAt: 0 }, impl)).toEqual([
      { id: "gpt-5.6-sol", label: "GPT-5.6 Sol", custom: true },
      { id: "claude-opus-5", label: "Claude Opus 5", custom: true },
    ]);
  });
});

describe("a Copilot account on the OpenAI-compatible engine", () => {
  it("chats on the plan's API with a fresh Copilot token and the integration headers, never the GitHub token", async () => {
    const chats: Array<{ url: string; headers: Headers }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/copilot_internal/v2/token")) {
        return json({ token: "tid=session", expires_at: Math.floor(Date.now() / 1000) + 1800, endpoints: { api: "https://api.individual.githubcopilot.com" } });
      }
      if (url.endsWith("/models")) return json({ data: [{ id: "gpt-5.6-sol", capabilities: { type: "chat" }, model_picker_enabled: true }] });
      chats.push({ url, headers: new Headers(init?.headers) });
      return new Response('data: {"choices":[{"delta":{"content":"hi"}}]}\ndata: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":1}}\ndata: [DONE]\n',
        { status: 200, headers: { "content-type": "text/event-stream" } });
    }));
    const inst = await OpenAICompatDriver.create({
      instanceId: "copilot-1", displayName: "Copilot", enabled: true,
      config: { url: "https://api.githubcopilot.com", apiKeyEnv: "GITHUB_COPILOT_TOKEN", model: "", provider: "", auth: "githubCopilot" },
      environment: { GITHUB_COPILOT_TOKEN: GITHUB_TOKEN },
    });
    try {
      await inst.refreshModels?.();
      expect(inst.models.default).toBe("gpt-5.6-sol");
      const snapshot = await inst.snapshot();
      expect(snapshot.billing).toBeUndefined(); // a subscription, not metered
      const recorder = recordEvents(inst.adapter);
      await inst.adapter.sendTurn({ threadId: "t", text: "hello", model: "gpt-5.6-sol" });
      await recorder.until((event) => event.type === "turn.completed");
      expect(chats).toHaveLength(1);
      expect(chats[0]!.url).toBe("https://api.individual.githubcopilot.com/chat/completions");
      expect(chats[0]!.headers.get("authorization")).toBe("Bearer tid=session");
      expect(chats[0]!.headers.get("copilot-integration-id")).toBe(COPILOT_HEADERS["copilot-integration-id"]);
    } finally {
      await inst.dispose();
    }
  });
});
