// Name: fixture identity; author: Atomic Engineering; date: 2026-10-27.
// Optional metadata for isolated tests, imported by fake-claude-cli.ts.
import { randomUUID } from "node:crypto";
// Optional provider metadata for identity telemetry tests; absent by default.
export const out = (obj: unknown) => {
  const frame = obj as { type?: string; message?: Record<string, unknown> };
  if (process.env.FAKE_CLAUDE_REPORTED_MODEL && frame.type === "assistant" && frame.message) {
    frame.message = { ...frame.message, model: process.env.FAKE_CLAUDE_REPORTED_MODEL, id: `response-${randomUUID()}` };
  }
  process.stdout.write(JSON.stringify(obj) + "\n");
};

