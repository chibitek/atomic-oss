import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { InstanceInfo } from "@/state/store";
import {
  enginesOffering,
  LocalModelsView,
  modelDetails,
  pullPercent,
  readPullStream,
  type LocalModelsListing,
  type PullState,
} from "./LocalModelsSettings";

vi.mock("@/state/store", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/state/store")>(),
  useStore: () => ({ state: { bots: [], instances: [], config: null }, dispatch: () => {}, refreshInstances: async () => {} }),
}));

const GB = 1024 ** 3;
const listing: LocalModelsListing = {
  ollama: {
    state: "running",
    version: "0.12.3",
    downloadUrl: "https://ollama.com/download",
    models: [
      { name: "gpt-oss:120b-cloud", sizeBytes: 384, parameterSize: "116.8B", cloud: true, usedBy: [] },
      { name: "qwen3:8b", sizeBytes: 5.2 * GB, family: "qwen3", parameterSize: "8.2B", quantization: "Q4_K_M", cloud: false, usedBy: [{ kind: "bot", id: "b1", name: "Scout" }] },
    ],
  },
  others: [{ label: "LM Studio", models: ["glm-4.7-flash"] }],
  memoryBytes: 16 * GB,
  runsOtherServices: false,
};

const render = (props: { listing: LocalModelsListing | null; pull?: PullState | null }) => renderToStaticMarkup(createElement(LocalModelsView, {
  listing: props.listing, loadError: null, pull: props.pull ?? null, removing: null,
  onRefresh: () => {}, onPull: () => {}, onCancelPull: () => {}, onRemove: () => {},
}));

describe("Local models section", () => {
  it("lists installed models with details, cloud marks, users and other local servers", () => {
    const html = render({ listing });
    expect(html).toContain("Ollama 0.12.3 is running");
    expect(html).toContain('data-local-model="qwen3:8b"');
    expect(html).toContain("8.2B · Q4_K_M · qwen3 · 5.2 GB");
    expect(html).toContain("Used by Scout");
    expect(html).toContain("Runs on Ollama Cloud, billed to your Ollama plan");
    expect(html).toContain("Not used by any bot yet");
    expect(html).toContain("LM Studio");
    expect(html).toContain("glm-4.7-flash");
    expect(html).toContain("Get models");
  });

  it("says when Ollama is stopped or missing, and offers to open or install it right here", () => {
    const stopped = render({ listing: { ...listing, ollama: { ...listing.ollama, state: "stopped", models: [] } } });
    expect(stopped).toContain("Ollama is not running");
    expect(stopped).toContain("Open Ollama</button>");
    expect(stopped).not.toContain("Get models");
    const missing = render({ listing: { ...listing, ollama: { ...listing.ollama, state: "missing", models: [] } } });
    expect(missing).toContain("Ollama is not installed");
    expect(missing).toContain("Install Ollama</button>");
    expect(missing).not.toContain("https://ollama.com/download");
  });

  it("shows download progress with a Cancel button, and the error when it fails", () => {
    const running = render({ listing, pull: { name: "qwen3:14b", status: "pulling abc", total: 4 * GB, completed: GB } });
    expect(running).toContain("Downloading qwen3:14b");
    expect(running).toContain("25% · 1.0 GB of 4.0 GB");
    expect(running).toContain('aria-valuenow="25"');
    expect(running).toContain(">Cancel<");
    const failed = render({ listing, pull: { name: "nope:1b", status: "", error: "pull model manifest: file does not exist" } });
    expect(failed).toContain("nope:1b did not download.");
    expect(failed).toContain("pull model manifest: file does not exist");
    expect(failed).not.toContain(">Cancel<");
  });
});

describe("helpers", () => {
  it("formats details and progress", () => {
    expect(modelDetails({ name: "a", sizeBytes: 300 * 1024 ** 2, cloud: false, usedBy: [] })).toBe("300 MB");
    expect(pullPercent({})).toBeNull();
    expect(pullPercent({ total: 200, completed: 50 })).toBe(25);
  });

  it("finds engines whose model list offers the Ollama model", () => {
    const engine = (instanceId: string, ids: string[], state: "available" | "unavailable" = "available") => ({
      instanceId, driverKind: "piAgent", displayName: instanceId, snapshot: { state },
      models: { default: "", options: ids.map((id) => ({ id, label: id })) },
    }) as InstanceInfo;
    const found = enginesOffering("qwen3:8b", [
      engine("pi", ["ollama::qwen3:8b"]),
      engine("kimi", ["local_ollama::qwen3:8b"]),
      engine("down", ["ollama::qwen3:8b"], "unavailable"),
      engine("claude", ["sonnet"]),
    ]);
    expect(found.map((row) => [row.instance.instanceId, row.modelId])).toEqual([["pi", "ollama::qwen3:8b"], ["kimi", "local_ollama::qwen3:8b"]]);
  });

  it("reads NDJSON progress split across chunks", async () => {
    const encoder = new TextEncoder();
    const parts = ['{"status":"pulling","total":10,', '"completed":5}\n{"status":"success"}\n{"do', 'ne":true}'];
    const body = new ReadableStream<Uint8Array>({ start(controller) { for (const part of parts) controller.enqueue(encoder.encode(part)); controller.close(); } });
    const events: unknown[] = [];
    await readPullStream(body, (event) => events.push(event));
    expect(events).toEqual([{ status: "pulling", total: 10, completed: 5 }, { status: "success" }, { done: true }]);
  });
});
