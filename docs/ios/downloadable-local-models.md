# Downloadable local models

Local implementation on `Dev_Erick-ios-downloadable-models`, based on `c6e747e1`.
Mochii: https://mochii.example.invalid/projects/080965c2-afad-47d4-8c56-97a390b7fd18?taskId=1cf261fe-73ee-45b7-a872-4b040b3e994f

The standalone chat offers Apple Intelligence and two downloadable Qwen 3 models.
The selection persists. Missing models do not trigger a cloud request or silently
select another model. The Models screen handles download, cancellation and removal.
Inference reads a local directory using MLX; it does not call a desktop server.

## Runtime and downloads

- MLX Swift LM 3.32.3 and Swift Transformers 1.3.0 are explicit app dependencies.
  CompanionCore remains independently testable without MLX.
- The catalog pins Hugging Face revisions and SHA-256 hashes for every file.
  Downloads use an ephemeral session, stage files, verify bytes and hashes, then
  publish a ready marker with the completed directory. Partial downloads cannot
  appear installed. Interrupted staging is removed on refresh.
- Weights are excluded from device backups. Local chat uses its existing protected
  store, not the weights directory. No authentication/token storage code changed.
- Downloads currently run in the foreground and restart after cancellation. Progress
  reports bytes received during each file transfer. The active download and cancel
  control appear above the model list, including when returning to this screen.
  Received bytes do not mark a model ready: every file must still pass verification.
- Both catalog entries are MLX community conversions of Qwen 3 (0.6B and 1.7B,
  4-bit), linked to their pinned model pages. This initial verified catalog is not
  a claim of benchmark leadership or universal tool support.
- No tools, connectors, or remote inference are enabled in downloaded-model chat.

## Memory policy

`LocalModelMemoryFit` ports `shared/local-models.ts`'s formula:
weights × 1.25 + 6 GiB fits; weights + 3 GiB is tight; otherwise too big.
Unknown capacity fails closed on iOS. Recommendation boundaries reuse the Mac's
7.5 / 15.5 GiB rounding thresholds: small model at 8 GB, larger at 16 GB.
Below that, no recommendation is made; an estimated tight fit remains a manual choice.

Update (Warm Brain, Oct 2026): fit and the suggestion on iOS now use the process
memory limit measured at launch, the model stays loaded between messages, and
the KV cache is reused and compressed. See `warm-brain-local-models.md`.

Immediately before inference, iOS checks `os_proc_available_memory()` against
weights × 1.25 + 512 MiB and rejects critical thermal state. Generation is serialized,
limited to 256 output tokens and a shaped 2048-token context estimate. Token shaping
uses the existing character heuristic, not exact tokenizer counts. This is a conservative
estimate, not proof against memory pressure or a matrix of every iPhone/iPad.

## Checks

Core: `swift test --package-path ios`.
Generate project: `cd ios && xcodegen generate`.

Simulator UI regressions (select an available simulator):

```sh
xcodebuild -project Atomic.xcodeproj -scheme Atomic \
  -destination 'platform=iOS Simulator,id=<simulator-id>' \
  -derivedDataPath build-models -skipMacroValidation -collect-test-diagnostics never CODE_SIGNING_ALLOWED=NO \
  -only-testing:AtomicUITests/LocalChatUITests \
  -only-testing:AtomicUITests/OnDeviceIntelligenceUITests test
```

Physical inference (existing development signing required):

```sh
xcodebuild -project Atomic.xcodeproj -scheme LocalModelsDevice \
  -destination 'id=<physical-device-id>' -derivedDataPath build-models \
  -skipMacroValidation test
```

The device scheme installs a separate test host. It does not replace Atomic or
read its conversations. Real FoundationModels must be available; unavailability
fails the test. Simulator inference is explicitly skipped. Download tests fetch
actual weights, generate a nonempty reply, remove the weights, and verify removal.
The macro-validation flag is for the pinned upstream tokenizer adapter macro.
Xcode's Metal Toolchain component is required for compilation.

## Verification on 2026-10-04

- Full core suite: 578 tests passed.
- Simulator app build: passed.
- Simulator chat/Settings UI regressions: 9 tests passed, including Models navigation.
- Physical iPhone 17 Pro Max, iOS 27.0: FoundationModels returned "Four."
- Same physical iPhone: Qwen 3 0.6B downloaded, returned "Two plus two is four.",
  then passed removal verification. Two device tests passed.
- The larger Qwen 3 1.7B device test was blocked by device lock; the waiting launch
  was stopped. No pass claimed.
- No real-iPad run, network-disabled run, prolonged thermal/battery benchmark, or
  background-resume support is claimed. This remains local work, not a release.

## Integration verification on 2026-10-05

Integrated with main 6824cf50 on Dev_Erick-ios-model-integration (local merge
50e5ae53). Core suite rerun: 578 tests passed. The previously blocked physical
Qwen 3 1.7B test now passes: checksum-verified download, inference reply
"Two plus two is four.", and removal. One device test passed in 24.357 seconds.
This used the separate test host on the iPhone 17 Pro Max, not the shipping app.
The integrated app also built and passed all 9 chat/Settings UI tests on the
iPad Pro 13-inch (M5) simulator. UI tests use the preview runtime; they do not
prove physical iPad inference.

## Next-build release notes (draft)

- Chat on this device without pairing a computer using Apple Intelligence on supported devices.
- Download Qwen 3 0.6B or 1.7B for local text chat, with memory-fit guidance and verified downloads.
- Cancel downloads and remove models to reclaim storage.
- Local conversations stay on the device. Tools and connectors are not available in local chat.

These notes describe the local candidate, not TestFlight build 18. No new build
number, upload, protected-branch merge or publication is included in this change.

## Sources

- https://github.com/ml-explore/mlx-swift-lm/tree/3.32.3
- https://github.com/huggingface/swift-transformers/tree/1.3.0
- https://huggingface.co/mlx-community/Qwen3-0.6B-4bit/tree/73e3e38d981303bc594367cd910ea6eb48349da8
- https://huggingface.co/mlx-community/Qwen3-1.7B-4bit/tree/3b1b1768f8f8cf8351c712464f906e86c2b8269e

## Build 38

In Settings > On-device models, start a download and watch the received-byte
progress at the top of the list. You can leave this screen and return to cancel
or check progress. Keep Atomic open until completion. Cancelling removes the
partial download; trying again starts it over. Existing downloaded models remain
available after this update. This release does not add background downloading.

Real transfer regression (downloads the smaller pinned model into temporary storage):
`ATOMIC_VERIFY_MODEL_DOWNLOAD=1 swift test --package-path ios --filter DownloadedModelsTests`

Build 38 validation: 628 core tests passed, including a real pinned-model transfer
into temporary storage with intermediate progress events and checksum verification.
The simulator UI test passed: start download, leave the screen, return, cancel,
and verify Download is enabled again. Xcode 27.1 stalled while finalizing the
passing UI result; the owned runner was stopped after the suite completed.
Copy checks pass. These checks do not prove physical-device background downloads.
