<!-- spec-to-ship: plan -->
# Plan: consistent iOS chat and quiet activity

## Goal

Deliver the requested shared chat presentation and quiet activity defaults without changing provider or credential behavior.

## Source spec

[User-requested scope](spec.md).

## Dependency graph

Activity policy and shared presentation precede integrated UI checks; passing verification precedes signed internal distribution.

## Tasks

### Task 1: Activity policy and receipt shape

- Acceptance: unset and invalid preferences hide activity; explicit choices remain; receipts wrap without ovals.
- Verify: ChatPreferencesTests and ActivityVisibilityUITests.

### Task 2: Shared standalone presentation

- Acceptance: local and Ollama use connected message rendering, header styling and composer controls; secondary navigation retains Back.
- Verify: LocalChatUITests, ComposerReturnUITests and exported screenshots.

### Task 3: Internal delivery

- Acceptance: signed build processes and is available to Chibitek Internal.
- Verify: archive signature, artifact checksum and scripts/verify-testflight.mjs.

## Checkpoints

Inspect rendered screenshots after UI checks. Check signature before upload and Apple processing after upload. No Git push or merge is authorized.

## Risks

Renderer reuse could accidentally interpret attachment markers in standalone text; disable remote attachment parsing when no remote chat exists. Stop dictation on navigation, interruption and new conversation. Preserve credential and persistence code.
