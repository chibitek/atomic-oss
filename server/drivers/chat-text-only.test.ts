// Z.ai's GLM-5.3 reads text only and answers an image part with HTTP 400
// "messages.content.type is invalid, allowed values: ['text']". The chat
// driver sends the request once more with a note in place of each image and
// remembers the model, so later requests are text-only from the start.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { removeTempDir } from "../testing/cleanup.ts";
import { recordEvents } from "../testing/events.ts";
import type { ChatContentPart } from "./chat-images.ts";
import { forgetTextOnlyModels, hasImageParts, IMAGE_OMITTED_NOTE, isImagePartRefusal, learnTextOnly, sendableMessages, withoutImages } from "./chat-text-only.ts";
import { OpenAICompatDriver } from "./openai-compat.ts";

const ZAI_REFUSAL = JSON.stringify({ error: { code: "1210", message: "messages.content.type is invalid, allowed values: ['text']" } });
const ONE_PIXEL_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const image: ChatContentPart = { type: "image_url", image_url: { url: `data:image/png;base64,${ONE_PIXEL_PNG}` } };
const attachment = (path: string) => ({ path, mime: "image/png" as const, bytes: Buffer.from(ONE_PIXEL_PNG, "base64").length });

afterEach(() => {
  forgetTextOnlyModels();
});

describe("text-only chat models", () => {
  it("recognises an image-part refusal, and only on a client-error status", () => {
    expect(isImagePartRefusal(400, ZAI_REFUSAL)).toBe(true);
    expect(isImagePartRefusal(400, "Invalid content type. image_url is only supported by certain models.")).toBe(true);
    expect(isImagePartRefusal(400, "This model does not support image inputs.")).toBe(true);
    expect(isImagePartRefusal(500, ZAI_REFUSAL)).toBe(false);
    expect(isImagePartRefusal(400, "messages.content.type is invalid, allowed values: ['text', 'image_url']")).toBe(false);
    expect(isImagePartRefusal(400, "max_tokens is too large")).toBe(false);
  });

  it("puts a note where each image was and leaves text-only messages untouched", () => {
    const plain = { role: "user", content: "hello" };
    const screenshot = { role: "user", content: [{ type: "text", text: "Screenshot result from tool call c1:" }, image] as ChatContentPart[] };
    const out = withoutImages([plain, screenshot]);
    expect(out[0]).toBe(plain);
    expect(out[1]).toEqual({ role: "user", content: `Screenshot result from tool call c1:\n${IMAGE_OMITTED_NOTE}` });
    expect(hasImageParts(out)).toBe(false);
  });

  it("learns per endpoint and model, and only from a request that carried images", () => {
    const withImage = [{ content: [image] as ChatContentPart[] }];
    expect(learnTextOnly("https://api.z.ai/v1", "glm-5.3", 400, ZAI_REFUSAL, [{ content: "text" }])).toBe(false);
    expect(learnTextOnly("https://api.z.ai/v1", "glm-5.3", 400, "max_tokens is too large", withImage)).toBe(false);
    expect(sendableMessages("https://api.z.ai/v1", "glm-5.3", withImage)).toBe(withImage);
    expect(learnTextOnly("https://api.z.ai/v1", "glm-5.3", 400, ZAI_REFUSAL, withImage)).toBe(true);
    expect(sendableMessages("https://api.z.ai/v1", "glm-5.3", withImage)).toEqual([{ content: IMAGE_OMITTED_NOTE }]);
    expect(sendableMessages("https://api.z.ai/v1", "glm-5v", withImage)).toBe(withImage);
    expect(sendableMessages("https://other.example/v1", "glm-5.3", withImage)).toBe(withImage);
  });
});

describe("OpenAI-compatible driver with a text-only model", () => {
  let scratch: string;

  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "omb-chat-text-only-"));
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await removeTempDir(scratch);
  });

  it("retries once without the image, then sends later turns text-only from the start", async () => {
    const picture = join(scratch, "picture.png");
    writeFileSync(picture, Buffer.from(ONE_PIXEL_PNG, "base64"));
    const bodies: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
    const hasImage = (body: (typeof bodies)[number]) => JSON.stringify(body).includes("image_url");
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (!String(input).endsWith("/chat/completions")) return new Response('{"data":[]}', { headers: { "content-type": "application/json" } });
      const body = JSON.parse(String(init?.body)) as (typeof bodies)[number];
      bodies.push(body);
      if (hasImage(body)) return new Response(ZAI_REFUSAL, { status: 400, headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify({ model: "glm-5.3", choices: [{ message: { content: "I cannot see images." }, finish_reason: "stop" }] }),
        { headers: { "content-type": "application/json" } });
    }));
    const instance = await OpenAICompatDriver.create({
      instanceId: "zai-text-only", displayName: "Z.ai", enabled: true,
      config: { url: "https://api.z.ai/api/coding/paas/v4", apiKeyEnv: "FIXTURE_KEY", model: "glm-5.3" }, environment: { FIXTURE_KEY: "synthetic" },
    });
    const recorder = recordEvents(instance.adapter);
    try {
      const first = await instance.adapter.sendTurn({ threadId: "t-text-only-1", text: "What is in this picture?", model: "glm-5.3", images: [attachment(picture)] });
      expect(await recorder.until((e) => e.type === "turn.completed" && e.turnId === first.turnId)).toMatchObject({ ok: true });
      expect(recorder.events.some((e) => e.type === "runtime.error")).toBe(false);
      expect(bodies.map(hasImage)).toEqual([true, false]);
      expect(bodies[1].messages.at(-1)).toEqual({ role: "user", content: `What is in this picture?\n${IMAGE_OMITTED_NOTE}` });

      const second = await instance.adapter.sendTurn({ threadId: "t-text-only-2", text: "And this one?", model: "glm-5.3", images: [attachment(picture)] });
      expect(await recorder.until((e) => e.type === "turn.completed" && e.turnId === second.turnId)).toMatchObject({ ok: true });
      expect(bodies.map(hasImage)).toEqual([true, false, false]);
    } finally {
      recorder.stop();
      await instance.dispose();
    }
  });

  it("fails the turn as before when the refusal is not about images", async () => {
    const picture = join(scratch, "picture.png");
    writeFileSync(picture, Buffer.from(ONE_PIXEL_PNG, "base64"));
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      if (!String(input).endsWith("/chat/completions")) return new Response('{"data":[]}', { headers: { "content-type": "application/json" } });
      calls += 1;
      return new Response('{"error":{"message":"max_tokens is too large"}}', { status: 400, headers: { "content-type": "application/json" } });
    }));
    const instance = await OpenAICompatDriver.create({
      instanceId: "zai-other-400", displayName: "Z.ai", enabled: true,
      config: { url: "https://api.z.ai/api/coding/paas/v4", apiKeyEnv: "FIXTURE_KEY", model: "glm-5.3" }, environment: { FIXTURE_KEY: "synthetic" },
    });
    const recorder = recordEvents(instance.adapter);
    try {
      await instance.adapter.sendTurn({ threadId: "t-other-400", text: "Look", model: "glm-5.3", images: [attachment(picture)] });
      expect(await recorder.until((e) => e.type === "turn.completed")).toMatchObject({ ok: false });
      expect(calls).toBe(1);
    } finally {
      recorder.stop();
      await instance.dispose();
    }
  });
});
