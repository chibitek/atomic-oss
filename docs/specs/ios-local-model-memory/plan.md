<!-- spec-to-ship: plan -->
# Plan: iOS local models, warm model, compressed cache, compute choice and real memory

Draft, Oct 30, 2026. Nothing here is built yet. Each task is its own draft PR into `Dev_Erick`.

## Goal

Make the on-device model feel instant on the second message and never get Atomic killed for memory. Four parts:

1. Keep the model loaded between messages, and give memory back in steps instead of all at once.
2. Keep each conversation's cache compressed, count it against memory, and bring it back after the app returns.
3. Pick GPU or Neural Engine by how long the reply will be, using real phone measurements.
4. Measure the app's real usable memory right before picking a model size, not once at launch.

## Source spec

[research.md](research.md) (sources S1 to S27 and what is still unproven). Builds on #459 (Warm Brain, in `Dev_Erick`) and PR #471 (debug memory probe and `LocalModelSizePicker`).

## Dependency graph

- Task 1 (device baseline) needs PR #471 built in Xcode. Everything else waits on its numbers.
- Task 2 (real memory before the pick) needs Task 1.
- Task 3 (cache shapes in the catalog) is independent and can start now.
- Task 4 (stepped release) needs Task 1's pressure logs.
- Task 5 (save and restore the warm cache) needs Tasks 3 and 4.
- Task 6 (thermal wiring) is independent and small.
- Task 7 (Neural Engine experiment) needs Task 1, and stops for Erick before any new runtime.

## Tasks

### Task 1: Device baseline with the probe

- Files: none in code. Results go in `docs/specs/ios-local-model-memory/device-runs.md`.
- Acceptance:
  - A debug build of PR #471 runs on at least one iPhone with `-atomic-memory-probe`, with and without the increased-memory-limit entitlement (the A/B in research.md).
  - Recorded per run: `lowestLimitMB`, `highestLimitMB`, pressure events, memory warnings, `increasedMemoryLimit`, and the `ATOMIC_LOCAL_BENCH` line for turn 1 and turn 2 of one chat.
  - Any jetsam report from the session is matched to the last probe line.
- Verify: the log lines pasted into `device-runs.md`, and the A/B shows whether the entitlement raised the limit.

### Task 2: Measure real usable memory right before the size pick

- Files: `ios/Sources/CompanionCore/LocalMemoryProbe.swift`, `ios/App/DownloadedModels.swift`, `ios/App/DeviceMemoryProbe.swift`, tests in `LocalMemoryProbeTests.swift` and `LocalMemoryCheckTests.swift`.
- Acceptance:
  - When Settings shows the suggested model, and again right before a cold load, the app takes a short burst of samples (proposed: 5 samples over 1 second) and feeds them to `LocalModelSizePicker`, together with pressure seen since launch.
  - `unmeasured` falls back to #459's launch-time `recommended(budget:)`, so the simulator and tests behave as today.
  - The picker gets the warm-cache bytes from Task 3 through `extraResidentBytes`.
  - Behind a debug setting first. It becomes the default only after Task 1's numbers show it never picks a bigger model than the launch rule on the same phone.
- Verify: `swift test --package-path ios` on a Mac, with new tests for the burst (lowest of the burst wins, an empty burst is unmeasured). Then one device run logged in `device-runs.md`.

### Task 3: Real cache sizes for each catalog model

- Files: `ios/Sources/CompanionCore/Resources/local-models.json`, `ios/Sources/CompanionCore/DownloadedModels.swift`, tests.
- Acceptance:
  - Each catalog entry carries `layers`, `kvHeads` and `headDim`, copied from the model's own `config.json` at its pinned revision.
  - A helper returns the warm-cache bytes for N sessions at the context size and compression in use, using `LocalModelSizePicker.kvCacheBytes`.
  - A test checks the Qwen3 1.7B figure from research.md (224 MiB fp16, about 81 MiB at 2.75x per session).
- Verify: `swift test --package-path ios`; each new number links to its `config.json` in the PR body.

### Task 4: Give memory back in steps

- Files: `ios/App/DownloadedModels.swift`, a pure release rule in `ios/Sources/CompanionCore/LocalModelRuntimePolicy.swift`, tests.
- Acceptance:
  - Dispatch `warning` pressure drops the warm conversation caches and keeps the weights.
  - `critical` pressure, a memory warning, going to the background, a model switch or a model removal drops everything, as #459 does now.
  - The rule is a pure function (pressure in, what to release out) with unit tests. The runner only applies it.
  - Ships only if Task 1's logs show `warning` arriving before memory warnings on a real phone. Otherwise this task closes with a note.
- Verify: `swift test --package-path ios`; a device run where a warning is forced (open a large app beside Atomic) logs a cache drop with the weights kept, and no jetsam.

### Task 5: Save the compressed cache on background and restore it on return

- Files: `ios/App/DownloadedModels.swift`, a pure match rule in CompanionCore, tests.
- Acceptance:
  - On background, the warm session's compressed cache is saved to the app's caches folder with the transcript hash and token prefix, as the mlx-swift-lm docs advise (S9).
  - On return, it is restored only when the hash matches the transcript the app sends. Anything else rebuilds, as #459 does.
  - Kept only if a device run shows restore is faster than re-prefilling 2,048 tokens. The `ATOMIC_LOCAL_BENCH` line records both.
  - Saved caches are removed when the conversation or the model is removed, and never leave the phone.
- Verify: `swift test --package-path ios` for the match rule; two device benchmark lines, restore and rebuild, in `device-runs.md`.

### Task 6: Use the phone's thermal state for "device is hot"

- Files: `ios/App/DownloadedModels.swift`, `LocalModelRuntimePolicyTests.swift`.
- Acceptance: `deviceIsHot` reads `ProcessInfo.thermalState` (`.serious` or worse) at each turn. A test confirms a hot device picks the Neural Engine by policy and still runs on the GPU while that path is not built, with the reason saying so.
- Verify: `swift test --package-path ios`.

### Task 7: Neural Engine versus GPU experiment, by reply length

- Files: experiment notes in `device-runs.md`. No app code.
- Acceptance:
  - One model (Qwen3 1.7B) runs as MLX on the GPU and as a Core ML build with `.cpuAndNeuralEngine` and a stateful KV cache on the same phone.
  - Recorded: tokens per second, first-token time and thermal state at minutes 0, 1, 5 and 10, for a 256-token reply and a 2,048-token reply.
  - Result: either a measured value for `LocalComputePlanner.sustainedReplyTokens` or a written "keep GPU only".
  - Building a Core ML runtime into the app is a new runtime and stops for Erick's explicit go.
- Verify: the table in `device-runs.md`.

## Checkpoints

- After Task 1: review the numbers with Erick before Tasks 2, 4 and 7.
- Before Task 7 ships any app code: Erick's explicit go for a Core ML runtime.
- Each task: draft PR into `Dev_Erick`. No merge, TestFlight or release without Erick.

## Risks

- The memory limit moves while the app runs (S1). Mitigation: Task 2 measures right before the pick and trusts the lowest value.
- A smaller pick under pressure feels like a worse model. Mitigation: the pick is shown in Settings with its reason, and the person can still choose.
- A saved cache is chat content on disk. Mitigation: caches folder only, removed with the chat, never synced.
- The Neural Engine path may not beat the GPU for chat replies (S25). Mitigation: Task 7 measures before any build.
- Device runs need Erick's iPhone and an Xcode Mac. Nothing in Tasks 1, 2, 4, 5 or 7 can be proven from Linux.
