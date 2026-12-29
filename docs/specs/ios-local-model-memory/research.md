# Research spec: keeping the iOS local model warm, reusing its KV cache, and choosing GPU or Neural Engine

Status: research, Oct 29, 2026. Requested by Erick through Chief of Staff.
Branch `Dev_Erick-ios-memory-probe-research`, based on `Dev_Erick` at
`d16d0c1f`.

This builds on PR #459 (merged into `Dev_Erick` as `341cba6f`), which is
documented in [`docs/ios/warm-brain-local-models.md`](../../ios/warm-brain-local-models.md).
It does not repeat that work. Where #459 already does something, this page
says so and covers only the next step.

How to read the labels:

- **Sourced** means a cited document says it.
- **Measured** means we ran it. Nothing in this page has been measured on an
  iPhone yet.
- **Unproven** means it is our idea or inference. It has to be measured
  before anyone relies on it.

Every source in the list at the end was fetched on Oct 29, 2026 and the
quoted point was checked against the fetched text.

## What #459 already ships

- The model stays loaded between messages. Up to two `ChatSession`s stay
  warm, so turn 2 and later prefill only the new message.
- The KV cache is compressed in memory with mlx-swift-lm's `turbo8v3`
  preset, which the library documents at about 2.75x smaller than fp16 [S9].
- Everything is released on a memory warning, on background, on model
  removal and on model switch.
- `LocalComputePlanner` picks GPU or Neural Engine by expected reply length.
  The Neural Engine is not built, so it always falls back to the GPU.
- At launch, one `os_proc_available_memory()` + `phys_footprint` sample sets
  the process limit used for fit and the suggested model.

## What this PR adds

1. This research page.
2. A debug-only memory probe, `ios/App/MemoryHeadroomProbe.swift`. It is
   compiled only in DEBUG builds, and even there it runs only when Atomic is
   launched with `-atomic-memory-probe` or `ATOMIC_MEMORY_PROBE=1`. It only
   logs. It never changes which model the app suggests or loads.
3. A pure model-size rule, `LocalModelSizePicker` in
   `ios/Sources/CompanionCore/LocalMemoryProbe.swift`, with unit tests in
   `ios/Tests/CompanionCoreTests/LocalMemoryProbeTests.swift`. Only the probe's
   log line uses it today.

## (a) Keeping the model loaded between messages

### What the sources say

- **The memory limit is not fixed.** Apple: `os_proc_available_memory()` is
  "the current memory limit minus the memory footprint of your app", and
  "memory limits can change during the app life cycle". It says to treat the
  value as advisory and not to cache it [S1]. #459 samples it once at launch,
  so a resident model can outlive the number that justified loading it.
- **The limit can be raised.** The increased-memory-limit entitlement says
  core features "may perform better by exceeding the default app memory
  limit on supported devices". It is "only available on some device models",
  and the app must still behave if extra memory isn't available [S2].
- **Jetsam reasons.** Jetsam reports give a `reason` for the process that was
  ended. `per-process-limit` means the app crossed its own limit.
  `vm-pageshortage` means the system needed memory for the foreground app [S4].
- **Warnings come first.** Apps get a low-memory notification under pressure,
  and the system ends apps only if pressure continues [S4]. The dispatch
  memory-pressure source reports `normal`, `warning` and `critical` [S5][S6].
  A memory warning is not always caused by your app; a phone call on a
  low-memory device can trigger one [S7].
- **Apple prewarms its own model.** `LanguageModelSession.prewarm(promptPrefix:)`
  "loads the resources required for this session into memory ahead of a
  request". Apple suggests calling it when a person starts typing, with at
  least 1 second before the request [S10].
- **GPU working set.** Metal's `recommendedMaxWorkingSetSize` approximates how
  much the GPU can allocate "without affecting its runtime performance" [S11].
  mlx-swift-lm can budget from it through `GPU.maxRecommendedWorkingSetBytes()`
  in its wired-memory policies [S12].

### Recommendations

1. **Measure the limit over time, not once.** Sourced reason: [S1]. The
   probe in this PR does this behind the debug flag. The picker uses the
   lowest limit seen.
2. **Release in stages (unproven).** On `warning` pressure, drop the warm
   sessions (KV caches) and keep the weights. Drop the weights only on
   `critical` pressure or a memory warning. Today #459 drops everything on a
   memory warning. Whether staging avoids jetsam on an iPhone is unproven;
   compare probe logs with jetsam reports [S4] before changing release code.
3. **Load the weights when the person starts typing (unproven for MLX).**
   This copies Apple's prewarm pattern [S10] for the cold path, for the case
   where the model was released. Apple documents prewarm only for its own
   framework, so the gain for MLX has to be measured with the
   `ATOMIC_LOCAL_BENCH` `loadMs` field from #459.
4. **Confirm the entitlement is provisioned.** The App IDs need the Increased
   Memory Limit capability (#459 signing note). The probe reads the build's
   embedded provisioning profile and logs `provisioned` or
   `requestedNotProvisioned`. See "Debug memory probe" below for what it can't
   tell.
5. **Wired-memory tickets (unproven on iOS).** mlx-swift-lm's
   `WiredMemoryManager` tickets [S12] could keep weights wired between turns.
   Its docs are written for Apple silicon in general, and the iPhone
   behavior is untested. Out of scope here.

## (b) Reusing a compressed conversation KV cache across turns

### What the sources say

- **mlx-swift-lm compression.** Prefill stays fp16, the cache compresses on
  the first decode step, and "compressed caches round-trip through
  prompt-cache save/restore". The `turbo8v3` preset is about 2.75x smaller
  and is the recommended default. Quantizing the keys with TurboQuant is
  where models break [S9].
- **Restored caches need their transcript.** "A restored raw cache has no
  transcript to replay". Apps that need exact recovery "should persist the
  corresponding token prefix and continuation state together with the
  cache" [S9].
- **Rotating caches can't be compressed.** `RotatingKVCache` cannot be
  quantized, and "a bounded compressed ring cache is not currently
  implemented" [S9][S13].
- **KV size formula.** For dense attention, KV bytes =
  2 x kvHeads x headDim x tokens x layers x bytesPerElement [S12].
  Qwen3 1.7B (the #459 benchmark default) has 28 layers, 8 KV heads and head
  dim 128 [S14]. At 2,048 tokens in fp16 that is 224 MiB per conversation, or
  about 81 MiB at 2.75x. This is arithmetic, not a measurement.
  `LocalModelSizePicker.kvCacheBytes` implements the formula and is tested
  on this shape.
- **Prefix reuse in llama.cpp.** With `cache_prompt`, llama.cpp compares the
  prompt with the previous one and evaluates only the unseen suffix. It warns
  that results may not be bit-for-bit identical. Slots can be saved to and
  restored from files [S15].
- **Papers.** KIVI quantizes keys per channel and values per token [S16].
  KVQuant quantizes keys before RoPE and reaches sub-4-bit KV [S17].
  TurboQuant (the method behind the `turbo*` presets) rotates vectors and
  then applies per-coordinate scalar quantizers [S18]. StreamingLLM keeps the
  first tokens ("attention sinks") to make window attention work past the
  cache size [S19]. H2O keeps the "heavy hitter" tokens that carry most of
  the attention [S20].

### Recommendations

1. **Keep `turbo8v3` as the default.** Sourced: [S9]. No change from #459.
2. **Save the warm cache to flash on background and restore it on return
   (unproven speed-up).** Save the compressed cache with the conversation's
   token prefix and transcript hash, as [S9] advises. Restore only when the
   hash matches; otherwise rebuild as #459 does. Unproven: whether restoring
   from flash beats re-prefilling 2,048 tokens on an iPhone. #459 already
   listed this as a follow-up.
3. **Cache the shared instructions prefix once (unproven API fit).** Every
   standalone chat starts with the same `LocalWarmBrain.instructions`. A
   snapshot taken after the instructions could seed new chats, the way
   llama.cpp reuses a common prefix [S15]. Unproven: whether `ChatSession` can
   be seeded from a snapshot and still keep a structured transcript. [S9]
   says a restored raw cache uses no transcript.
4. **Count warm caches against memory.** The picker's `extraResidentBytes`
   argument takes warm-session bytes from `kvCacheBytes`. For Qwen3 1.7B with
   two warm sessions at 2.75x, that is about 163 MiB. Catalog entries don't
   carry layer shapes yet, so the probe passes 0 today.
5. **Don't use sink or heavy-hitter eviction yet (unproven on these
   models).** StreamingLLM [S19] and H2O [S20] could replace the rebuild when
   a conversation outgrows 2,048 tokens. mlx-swift-lm can't compress a
   rotating cache [S9], so this would trade compression for length. It needs
   a quality check on Qwen3 and Gemma before anyone considers it.

## (c) Choosing Neural Engine or GPU by expected reply length

### What the sources say

- **MLX has no Neural Engine path.** MLX runs operations on `mx.cpu` or
  `mx.gpu` streams over unified memory [S21].
- **Core ML can use the Neural Engine.** `MLComputeUnits` has `.all`
  (including the Neural Engine), `.cpuAndGPU`, `.cpuAndNeuralEngine` and
  `.cpuOnly` [S22].
- **Core ML can keep the KV cache as state.** `MLState` holds state buffers
  between predictions. Predictions that share one state must run one at a
  time [S23][S24].
- **Apple put an 8B LLM on the GPU, not the Neural Engine.** Apple's Core ML
  Llama 3.1 write-up ran Llama 3.1 8B on a Mac's GPU "as the models like the
  Llama-3.1-8B-Instruct are usually constrained by memory bandwidth", at
  about 33 tokens/s on an M1 Max [S25].
- **The Neural Engine helps smaller transformers.** Apple's Neural Engine
  write-up made distilbert "up to 10 times faster" with "14 times less
  memory" after its optimizations [S26]. That is a small encoder model, not a
  chat decoder.
- **Thermal state is readable.** `ProcessInfo.ThermalState` and its change
  notification report the device's thermal state [S27].

### Recommendations

1. **Keep the GPU as the only working path.** Sourced reason: MLX has no
   Neural Engine path [S21], and Apple's own LLM example targets the GPU
   for bandwidth-bound decoding [S25]. No change from #459.
2. **Treat the 1,024-token threshold as unproven.** #459 based it on
   community measurements quoted in the internal brief ([N5] there): MLX
   keeps about 38% of its speed after 10 minutes, and a Core ML Neural Engine
   build keeps about 67%. Those numbers are not checked against a primary
   source here. Replies are capped at 256 tokens, so Automatic always picks
   the GPU today.
3. **Drive "hot" from `ProcessInfo.thermalState` (small change, sourced
   API).** The planner already has a `deviceIsHot` input [S27]. Wiring it to
   `.serious` or `.critical` belongs in a separate PR.
4. **The Neural Engine needs its own model build (unproven benefit).** It
   needs a Core ML conversion per model, with a stateful KV cache [S23][S24],
   which is a new runtime. Before any build, run the experiment below and
   compare MLX GPU with Core ML `.cpuAndNeuralEngine` on the same model.
   Measure tokens/s, first-token time and thermal state at minutes 0, 1, 5
   and 10.
5. **Split prefill and decode (unproven).** Apple describes decoding as
   bandwidth-bound [S25]. Prefill processes many tokens at once, so we expect
   it to be more compute-heavy, but no source here says so. A split (Neural
   Engine prefill, GPU decode) is a possible later step. Nothing cited shows
   it works on an iPhone, and it would need two model builds kept in sync.

## Debug memory probe

File: `ios/App/MemoryHeadroomProbe.swift`, wired from `DownloadedModels.init`
inside `#if DEBUG`. It also runs in the `AtomicModelTests` target, which
compiles `App/DownloadedModels.swift`. Off by default.

- **Samples:** `os_proc_available_memory()` [S1] and `phys_footprint` every 5
  seconds. The newest 720 samples are kept, about one hour.
- **Pressure:** a `DispatchSource` memory-pressure source for normal, warning
  and critical [S5][S6], plus a `UIApplication.didReceiveMemoryWarningNotification`
  count [S8]. A warning counts as at least `warning` pressure.
- **Entitlement:** the Info.plist marker #459 sets beside the entitlement,
  plus the build's `embedded.mobileprovision` [S2]. The profile's plist is
  read without checking its signature:
  - `provisioned`: the marker is set and the profile grants the entitlement.
  - `requestedNotProvisioned`: the marker is set but the profile doesn't
    grant it, so the App ID lacks the capability.
  - `notRequested`: the marker is absent or false.
  - `unknown`: there's no embedded profile. App Store and TestFlight builds
    strip it, and the simulator has none.
- **Output:** one `ATOMIC_MEMORY_PROBE {json}` line at start, on each pressure
  change, on each memory warning, and every 60 seconds. It includes the
  lowest and highest limit, lowest available, peak footprint, pressure,
  warnings, entitlement state and what the picker would choose.

It can't see two things:

- **Whether the kernel actually raised the limit.** No public API reports
  that. `provisioned` only means the signature can carry the entitlement
  [S2]. The proof is an A/B run on one phone: two builds, one without the
  entitlement, then compare `lowestLimitMB`. This is unproven until someone
  runs it.
- **Jetsam itself.** A jettisoned app can't log its own termination. Pull the
  device's JSON jetsam event report [S4] and match its time against the last
  probe line.

Run on a device (debug build, development signing): add
`-atomic-memory-probe` under Arguments Passed On Launch in the Atomic scheme,
run from Xcode, then read the lines:

```sh
log stream --predicate 'subsystem == "com.chibitek.atomic" AND category == "LocalModelMemory"'
```

## Model-size rule

`LocalModelSizePicker.pick(reading:models:extraResidentBytes:)` is pure and
unit-tested:

- **Ceiling:** the lowest limit seen, times a share for the worst pressure
  seen. The shares are 100% for normal, 75% for warning and 50% for critical
  (a memory warning counts as warning). The shares are starting values to
  tune from probe logs.
- **`fits`:** the first model in catalog rank whose working set (weights x
  1.25 + 512 MiB, unchanged from #459) plus extra resident bytes plus the
  1 GiB headroom fits the ceiling.
- **`tight`:** without headroom. Allowed only when no pressure or warning was
  seen.
- **`unmeasured`:** no sample had a usable limit, as in the simulator. The
  caller keeps #459's launch-time rule.
- **`nothingFits`:** measured, but no model fits.

It differs from #459's `recommended(budget:)` in three ways: it uses the
lowest of many samples instead of one, it cuts the ceiling under pressure,
and it never accepts `tight` after a warning. Making it the shipping rule
needs device logs and a separate PR.

## Verification

- **Passed:** 17 new `LocalMemoryProbeTests`, the 12 existing
  `LocalModelRuntimePolicyTests` and 9 `OnDeviceIntelligenceTests`, 38 in all,
  0 failures. Run with Swift 6.1.2 and 6.4 on Linux, in a scratch package
  built from the real CompanionCore sources those tests use. `CryptoKit`
  was swapped for a no-op stub there, since Linux has no CryptoKit, so
  `DownloadedModelsTests` (hashing) didn't run.
- **Passed:** `App/MemoryHeadroomProbe.swift` type-checks on Linux (Swift
  6.1.2, `DEBUG` defined, `-strict-concurrency=complete` with no warnings in
  the file). It was checked against stubs for UIKit, `os` and the Dispatch
  memory-pressure API, with signatures copied from Apple's SDK
  documentation.
- **Not verified:**
  - `swift test --package-path ios` on macOS (the full package imports
    CoreGraphics and ImageIO).
  - The Xcode build for simulator or device, and `xcodegen generate` with
    the `project.yml` change.
  - Any run on an iPhone: real limits, pressure events, the profile read on a
    signed build, and whether the increased limit is really in effect.
- **Not measured:** everything marked unproven above.

## Sources

All fetched Oct 29, 2026.

- [S1] Apple, `os_proc_available_memory`: https://developer.apple.com/documentation/os/os_proc_available_memory
- [S2] Apple, `com.apple.developer.kernel.increased-memory-limit`: https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.kernel.increased-memory-limit
- [S3] Apple, Extended Virtual Addressing entitlement (not used; listed because it is often confused with S2): https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.kernel.extended-virtual-addressing
- [S4] Apple, Identifying high-memory use with jetsam event reports: https://developer.apple.com/documentation/xcode/identifying-high-memory-use-with-jetsam-event-reports
- [S5] Apple, `DispatchSource.makeMemoryPressureSource(eventMask:queue:)`: https://developer.apple.com/documentation/dispatch/dispatchsource/makememorypressuresource(eventmask:queue:)
- [S6] Apple, `DispatchSource.MemoryPressureEvent`: https://developer.apple.com/documentation/dispatch/dispatchsource/memorypressureevent
- [S7] Apple, WWDC18 "iOS Memory Deep Dive" (session 416): https://developer.apple.com/videos/play/wwdc2018/416/
- [S8] Apple, `UIApplication.didReceiveMemoryWarningNotification`: https://developer.apple.com/documentation/uikit/uiapplication/didreceivememorywarningnotification
- [S9] mlx-swift-lm 3.32.3, KV Cache Quantization: https://github.com/ml-explore/mlx-swift-lm/blob/3.32.3/Libraries/MLXLMCommon/Documentation.docc/kv-cache-quantization.md
- [S10] Apple, `LanguageModelSession.prewarm(promptPrefix:)`: https://developer.apple.com/documentation/foundationmodels/languagemodelsession/prewarm(promptprefix:)
- [S11] Apple, `MTLDevice.recommendedMaxWorkingSetSize`: https://developer.apple.com/documentation/metal/mtldevice/recommendedmaxworkingsetsize
- [S12] mlx-swift-lm 3.32.3, Wired Memory and Weight Reservations: https://github.com/ml-explore/mlx-swift-lm/blob/3.32.3/Libraries/MLXLMCommon/Documentation.docc/wired-memory.md
- [S13] mlx-swift-lm 3.32.3, KV cache reference: https://github.com/ml-explore/mlx-swift-lm/blob/3.32.3/skills/mlx-swift-lm/references/kv-cache.md
- [S14] mlx-community/Qwen3-1.7B-4bit `config.json`: https://huggingface.co/mlx-community/Qwen3-1.7B-4bit/blob/main/config.json
- [S15] llama.cpp server README (`cache_prompt`, `--cache-reuse`, slot save/restore): https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md
- [S16] Liu et al., "KIVI: A Tuning-Free Asymmetric 2bit Quantization for KV Cache", arXiv:2402.02750: https://arxiv.org/abs/2402.02750
- [S17] Hooper et al., "KVQuant: Towards 10 Million Context Length LLM Inference with KV Cache Quantization", arXiv:2401.18079: https://arxiv.org/abs/2401.18079
- [S18] Zandieh et al., "TurboQuant: Online Vector Quantization with Near-optimal Distortion Rate", arXiv:2504.19874: https://arxiv.org/abs/2504.19874
- [S19] Xiao et al., "Efficient Streaming Language Models with Attention Sinks", arXiv:2309.17453: https://arxiv.org/abs/2309.17453
- [S20] Zhang et al., "H2O: Heavy-Hitter Oracle for Efficient Generative Inference of Large Language Models", arXiv:2306.14048: https://arxiv.org/abs/2306.14048
- [S21] MLX documentation, Unified Memory: https://ml-explore.github.io/mlx/build/html/usage/unified_memory.html
- [S22] Apple, `MLComputeUnits`: https://developer.apple.com/documentation/coreml/mlcomputeunits
- [S23] Apple, `MLState`: https://developer.apple.com/documentation/coreml/mlstate
- [S24] Apple, WWDC24 "Deploy machine learning and AI models on-device with Core ML" (session 10161): https://developer.apple.com/videos/play/wwdc2024/10161/
- [S25] Apple Machine Learning Research, "On Device Llama 3.1 with Core ML": https://machinelearning.apple.com/research/core-ml-on-device-llama
- [S26] Apple Machine Learning Research, "Deploying Transformers on the Apple Neural Engine": https://machinelearning.apple.com/research/neural-engine-transformers
- [S27] Apple, `ProcessInfo.ThermalState`: https://developer.apple.com/documentation/foundation/processinfo/thermalstate-swift.enum
