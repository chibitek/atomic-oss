// Built-in driver registration — upstream builtInDrivers.ts: a static
// array, nothing more. Adding a driver = write drivers/<x>.ts, append.
import type { AnyProviderDriver } from "../contracts.ts";
import { engineOnPlatform } from "../../shared/engine-platforms.ts";
import { AntigravityDriver } from "./antigravity.ts";
import { BoxAgentDriver } from "./boxagent.ts";
import { ClaudeDriver } from "./claude.ts";
import { CodexDriver } from "./codex.ts";
import { GrokDriver } from "./grok.ts";
import { GrokAgentDriver } from "./acp/grok.ts";
import { GeminiAgentDriver } from "./acp/gemini.ts";
import { KimiAgentDriver } from "./acp/kimi.ts";
import { DroidAgentDriver } from "./acp/droid.ts";
import { CursorAgentDriver } from "./acp/cursor.ts";
import { MuseCodeDriver } from "./muse-code.ts";
import { OpenCodeDriver } from "./acp/opencode-go.ts";
import { QwenAgentDriver } from "./acp/qwen.ts";
import { VibeAgentDriver } from "./acp/vibe.ts";
import { AtomicEngineDriver, CustomAcpDriver } from "./acp/custom.ts";
import { HermesAgentDriver } from "./acp/hermes.ts";
import { OpenAICompatDriver } from "./openai-compat.ts";
import { PiDriver } from "./pi.ts";
import { MistralDriver } from "./mistral.ts";
import { MinimaxDriver } from "./minimax.ts";
import { OllamaCloudDriver } from "./ollama-cloud.ts";
import { AppleIntelligenceDriver } from "./apple-intelligence.ts";

/** Every built-in driver, on every OS. Most code wants BUILT_IN_DRIVERS. */
export const ALL_BUILT_IN_DRIVERS: readonly AnyProviderDriver[] = [
  GrokDriver,
  GrokAgentDriver,
  GeminiAgentDriver,
  KimiAgentDriver,
  DroidAgentDriver,
  CursorAgentDriver,
  MuseCodeDriver,
  OpenCodeDriver,
  QwenAgentDriver,
  VibeAgentDriver,
  HermesAgentDriver,
  CustomAcpDriver,
  AtomicEngineDriver,
  PiDriver,
  OpenAICompatDriver,
  ClaudeDriver,
  CodexDriver,
  AntigravityDriver,
  BoxAgentDriver,
  MinimaxDriver,
  MistralDriver,
  OllamaCloudDriver,
  AppleIntelligenceDriver,
];

/** The drivers registered on `platform`: all of them minus any engine switched
 * off there (shared/engine-platforms.ts, e.g. Qwen on Windows for now). */
export function builtInDriversFor(platform: string): readonly AnyProviderDriver[] {
  return ALL_BUILT_IN_DRIVERS.filter((driver) => engineOnPlatform(driver.driverKind, platform));
}

export const BUILT_IN_DRIVERS: readonly AnyProviderDriver[] = builtInDriversFor(process.platform);
