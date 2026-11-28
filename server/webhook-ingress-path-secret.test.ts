import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

import { listenWebhookIngress, type WebhookIngress } from "./webhook-ingress.ts";
import { WebhookManager } from "./webhooks.ts";

let dir: string;
let ingress: WebhookIngress;
let endpointId: string;
const queued: unknown[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "omb-webhook-path-secret-"));
  const manager = new WebhookManager({
    file: join(dir, "webhooks.json"),
    botState: () => "ready",
    enqueue: (input) => {
      queued.push(input);
      return { id: `run-${queued.length}` };
    },
  });
  endpointId = manager.create({ name: "Build event", prompt: "Review the build", botId: "maus-1" }).webhook.endpointId;
  ingress = await listenWebhookIngress(manager, { port: 0 });
});

afterAll(async () => {
  await new Promise<void>((resolve) => ingress.server.close(() => resolve()));
  rmSync(dir, { recursive: true, force: true });
});

it("answers a malformed percent escape in the path secret like any wrong secret", async () => {
  const send = (secret: string) => fetch(`${ingress.baseUrl}/hooks/${endpointId}/${secret}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}",
  });
  const wrong = await send("wrong");
  expect(wrong.status).toBe(401);
  for (const malformed of ["%", "%E0%A4%A", "abc%zz", "%ff%fe"]) {
    const response = await send(malformed);
    expect(response.status).toBe(wrong.status);
    expect(await response.json()).toEqual({ error: "Invalid webhook URL or secret" });
  }
  expect(queued).toHaveLength(0);
});
