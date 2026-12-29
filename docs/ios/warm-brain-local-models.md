# Warm Brain, compute choice and measured memory for downloaded models

Spec: top three recommendations of the Atomic iOS on-device LLM brief
(Oct 29, 2026), requested by Erick on Oct 28, 2026. Branch
`Dev_Erick-ios-warm-brain`, based on `Dev_Erick` at `f75c029d`.

Runtime: mlx-swift-lm 3.32.3, already pinned. No new runtime. `mlx-swift`
is now declared in `project.yml` only so the app can import `MLX` for memory
stats and `Memory.clearCache()`; it was already resolved through mlx-swift-lm
with the same version range (0.32.3 up to the next minor).

## 1. Warm Brain: keep the model loaded, reuse the KV cache, store it compressed

Before: every message loaded the model from disk, built a new `ChatSession`,
flattened the transcript into one prompt and prefilled all of it.

Now (`App/DownloadedModels.swift`, `DownloadedModelRunner`):

- The last used model stays loaded between messages.
- Each recent conversation keeps its `ChatSession` (at most two: the
  standalone chat and one phone thread). mlx-swift-lm keeps the session's KV
  cache across `respond` calls, so turn 2 and later prefill only the new
  message.
- A session continues only when the transcript it has seen equals what the
  app sends now (`LocalWarmBrain.canContinue`). An edit, a deletion, a new
  conversation or a conversation that outgrows the 2,048-token context
  rebuilds the session from the most recent turns that fit
  (`LocalWarmBrain.seedTurns`). Turns are sent as structured chat messages
  instead of one flattened prompt.
- The KV cache is stored compressed in memory with mlx-swift-lm's TurboQuant
  `balanced` preset (`turbo8v3`: 8-bit affine keys, 3-bit TurboQuant values).
  The library documents about 2.75x smaller KV than fp16 for this preset.
  The brief's 4.6x figure is for about 3.5 bits per element (for example
  3-bit keys); the library calls key compression risky on Qwen3-class
  models, so the default stays at its recommended preset. Prefill is fp16
  and compresses on the first decode step. Layers a model cannot compress
  stay full precision (`compatibility: .allowPartial`); if a model rejects
  compression outright, the runner logs it and uses a full cache for that
  model.
- The model and all warm sessions are released on a memory warning, when
  Atomic goes to the background, when the model is removed, and when another
  model is chosen. `Memory.clearCache()` returns MLX's buffer cache.
- Before a turn on a resident model, the runner requires 256 MiB free
  instead of the full working set, since the weights are already counted.
- Settings > Local models > Performance > "Keep model ready between
  messages" turns it off. Off runs the old cold path unchanged, which is
  also the "before" side of the benchmark.

Not done: saving the KV cache to flash and restoring it after a relaunch
(the brief's prompt-cache snapshots). mlx-swift-lm supports
`saveCache`/`loadPromptCacheSnapshot`, but a restored raw cache has no
transcript and uses fragment continuation, which needs its own device
testing. Left for a follow-up.

## 2. Compute unit by reply length

`LocalComputePlanner` (CompanionCore) decides per reply:

- Automatic (default): GPU for replies under 1,024 tokens, Neural Engine for
  1,024 tokens and up or when the device is already hot (`.serious`).
- GPU or Neural Engine: always that unit.

The setting is Settings > Local models > Performance > "Run on".

Limitation: mlx-swift-lm runs on Metal (GPU) or the CPU only. A Neural
Engine path needs a Core ML or Core AI model build, which would be a new
runtime and is out of scope. `LocalComputePlanner.neuralEngineAvailable` is
`false`, so a Neural Engine choice falls back to the GPU, the reason is
logged in each `ATOMIC_LOCAL_BENCH` line (`compute`, `computeReason`), and
the Settings footer says so. Chat replies are capped at 256 tokens, so
Automatic currently resolves to the GPU anyway unless the device is hot.
Flipping `neuralEngineAvailable` is the hook for a future Core AI backend.

## 3. Measured memory budget

At launch, `DownloadedModels` measures (`App/DeviceMemoryProbe.swift`):

- `os_proc_available_memory()`
- the process `phys_footprint`
- `ProcessInfo.physicalMemory`

The process limit is available plus footprint. It is logged once as:

```
ATOMIC_MEMORY_BUDGET limit_mb=... available_mb=... footprint_mb=... physical_mb=... increased_memory_limit_requested=yes
```

Model fit and the suggestion now use that limit
(`LocalModelMemoryFit.estimate(model:budget:)`,
`DownloadableModel.recommended(budget:)`): `fits` means the working set
(weights x 1.25 + 512 MiB) plus 1 GiB headroom fits; `tight` means only the
working set fits. Unmeasured fails closed. The Models screen shows the
measured number. The runtime check of live available memory before each
turn is unchanged.

Entitlement: the app and the model test host now request
`com.apple.developer.kernel.increased-memory-limit`. The App IDs
`com.chibitek.atomic.companion` and `com.chibitek.atomic.modeltesthost`
need the Increased Memory Limit capability. Automatic signing with
`-allowProvisioningUpdates` adds it; confirm on the next signed device or
archive build. iOS has no public API to read a signed entitlement back, so
the log reports the `AtomicIncreasedMemoryLimitRequested` Info.plist marker
set beside it (`unknown` in the test host, which has a generated plist).

## Benchmarks (before and after)

Nothing here has been measured on a device yet. Each local turn logs one
line (subsystem `com.chibitek.atomic`, category `LocalModels`, and stdout):

```
ATOMIC_LOCAL_BENCH {"cachedPromptTokens":...,"compute":"gpu","computeReason":"...","firstTokenMs":...,"footprintMB":...,"generatedTokens":...,"kvCache":"balanced","loadMs":...,"mlxPeakMB":...,"mode":"warm","model":"...","peakFootprintMB":...,"promptTokens":...,"promptTokensPerSecond":...,"reusedSession":true,"tokensPerSecond":...,"totalMs":...}
```

On the iPhone 17 Pro Max, with existing development signing:

```sh
cd ios && xcodegen generate
TEST_RUNNER_ATOMIC_BENCH=1 xcodebuild -project Atomic.xcodeproj -scheme LocalModelsDevice \
  -destination 'id=<iphone-17-pro-max-id>' -derivedDataPath build-models -skipMacroValidation \
  -only-testing:AtomicModelTests/LocalModelDeviceTests/testMeasuredMemoryBudget \
  -only-testing:AtomicModelTests/LocalModelDeviceTests/testWarmBrainBeforeAfterBenchmark test \
  | grep -E 'ATOMIC_(MEMORY_BUDGET|LOCAL_BENCH)'
```

`TEST_RUNNER_ATOMIC_BENCH_MODEL=<catalog id>` picks another model (default
Qwen3 1.7B 4-bit). The benchmark runs the same three-turn conversation cold,
then warm, and fails if warm turns 2 and 3 reload the model or reuse no
cached prompt tokens. Weights stay installed unless
`TEST_RUNNER_ATOMIC_BENCH_REMOVE=1`. In the app, toggle "Keep model ready
between messages" and read the same lines with Console.app or
`log stream --predicate 'subsystem == "com.chibitek.atomic"'`.

Results table (fill from a real run only):

| Model | Mode | Turn | loadMs | firstTokenMs | tok/s | cached prompt tokens | peak footprint MB |
|---|---|---|---|---|---|---|---|
| | cold | 1-3 | | | | | |
| | warm | 1-3 | | | | | |

## Checks

- `swift test --package-path ios` covers the policy
  (`Tests/CompanionCoreTests/LocalModelRuntimePolicyTests.swift`).
- App and device-test compilation needs Xcode with the Metal toolchain.

## Next steps

Research for the follow-ups (staged release, cache persistence, the Neural
Engine question) and the debug-only memory probe:
[`docs/specs/ios-local-model-memory/research.md`](../specs/ios-local-model-memory/research.md).
