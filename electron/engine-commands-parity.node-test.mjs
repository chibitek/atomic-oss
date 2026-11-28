// The desktop shell's command check must agree with the server's, so a
// command the card shows is the same one Terminal is allowed to run.
import assert from "node:assert/strict";
import { test } from "node:test";

import { looksLikeCommand as shared } from "../shared/engine-commands.ts";
import { looksLikeCommand as desktop } from "./terminal-launch.mjs";

test("terminal-launch.mjs and shared/engine-commands.ts judge commands the same", () => {
  for (const text of [
    "npm install -g @openai/codex", "codex login", "irm https://x.ai/cli/install.ps1 | iex",
    "iex (irm https://hermes-agent.nousresearch.com/install.ps1)",
    "Create an Ollama API key at https://ollama.com/settings/keys, then save it in Settings",
    "Turn on Apple Intelligence in System Settings \u2192 Apple Intelligence & Siri.",
    "", " codex", "npm i x\nrm -rf ~", "-e x", "mmx auth login --api-key YOUR_MINIMAX_API_KEY", undefined, 42,
  ]) assert.equal(desktop(text), shared(text), String(text));
});
