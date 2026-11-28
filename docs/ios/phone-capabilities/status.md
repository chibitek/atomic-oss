# Independent iPhone capabilities: October 20, 2026

## Public YouTube import

Local candidate only: Phone chat's plus menu offers YouTube captions. Fixed public HTTPS watch/caption endpoints, no cookies or credential storage, no redirects, bounded streamed responses, timestamped JSON3 captions. User reviews captions before appending to the existing draft; normal send uses the selected model. The user can cancel the request. No new runtime LLM call.

Not complete: audio transcription, frame extraction, automatic pasted-link tool use, full desktop tool fallback, and TestFlight delivery. Public endpoints are unofficial and may return 403/429 or omit captions. Existing desktop watch-along code remains unchanged.

## Subscription sign-in

Atomic repo visibility was checked using `gh repo view`: PRIVATE.

- OpenAI: https://developers.openai.com/siwc/quickstart states private clients need selection/approval. The open-source flow documents dynamic public-client registration, PKCE, nonce, signed ID-token validation, rotating refresh tokens and direct Responses streaming. Atomic must establish its eligibility and issued client registration before enabling this. No approval or client ID has been verified. Do not substitute Codex's client ID. Native Swift implementation is technically possible after the appropriate registration is established.
- Claude: https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use explicitly restricts third-party Claude.ai login and consumer plan credential routing. Running the unmodified desktop Claude Code binary is a different supported path; it does not provide a native iPhone runtime. Requires an Anthropic-authorized route, not an API key relabeled as a subscription.
- Grok: official CLI docs https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/02-authentication.md document OAuth and device code for Grok itself. They do not establish registration or subscription inference rights for Atomic's iPhone client. Atomic-specific client registration remains unverified. No blanket claim that no possible route exists.

No authentication code or credentials were changed in this increment.

## MiniCPM-V 4.7 35B-A3B

Official model: https://huggingface.co/openbmb/MiniCPM-V-4.7-35B-A3B
Runtime: https://github.com/OpenBMB/llama.cpp-omni
Inspected main revision: a64932ec615e1463158129feaf2f0752d0c07a2e.
LES implementation is present in `src/llama-moe-slot.h` and associated source: lookahead prefetch, decode windows, expert cache and memory parking. It is not merely a missing model name in MLX. Deployment documentation: `docs/multimodal/minicpmv4.7.md`; optimization description: `docs/les/lookahead-expert-scheduling.md`.

Verified repository file metadata from https://huggingface.co/api/models/openbmb/MiniCPM-V-4.7-35B-A3B-GGUF/tree/main:

- mix_q3gud_im language weights: 15,503,944,896 bytes.
- Q4_K_M language weights: 21,166,255,008 bytes.
- default F16 vision projector: 1,119,575,840 bytes.
- DSpark F16 head: 789,442,368 bytes.

These files were not downloaded. The advertised 3 GB is working memory, not download/storage size. The model card reports iPhone 17 Pro Max; the current LES document instead lists newer iPhone 18 Pro Max measurements. Neither is an Atomic device benchmark.

Concrete integration sequence:

1. Pin and scan the native runtime revision; build its C/C++/Metal library for iOS device and simulator, including the multimodal projector and LES path.
2. Prove expert-weight preparation and the exact mixed-precision artifact/layout required by LES. A normal GGUF plus memory mapping alone is not evidence of 3 GB operation.
3. Add a native runner alongside MLX, retaining serialized generation, cancellation, thermal checks and explicit local-only execution. Keep native allocations out of the UI thread.
4. Extend verified download manifests with immutable revisions/hashes, accurate storage-space checks and a resumable multi-gigabyte download path.
5. Benchmark first-token delay, sustained generation, peak resident memory, background interruption and cancellation in the isolated physical-device test host before offering the model in the catalog.

No MiniCPM binary, catalog entry, download or performance claim was shipped. This remains an implementation prerequisite, not a finished feature.

## Verification

- `swift test --package-path ios --scratch-path /tmp/atomic-iphone-capabilities-tests`: 634 tests, one skipped, zero failures.
- Six focused YouTube tests cover URL/origin boundaries, timestamp parsing, size limits, redirect rejection, full two-request fetch and 429 handling using an isolated transport.
- Simulator Debug build passed. Existing pinned MLX macro dependency required `-skipMacroValidation` in the fresh DerivedData location.
- Isolated `PhoneWorkspaceUITests/testYouTubeCaptionsAreReachableWithoutPairingAndRejectForeignURLs` passed again after the final thread guard (13.432 seconds). Evidence: `/tmp/atomic-youtube-ui-final.log`.
- `pnpm copy:check` on both new production files passed, with two warnings caused by Swift exclamation syntax. Spec and plan validators passed; `git diff --check` passed.
- Live public-only probe of the user's video OhTHchyiGcg returned captions unavailable. No live extraction success is claimed. User's device and saved conversations were not changed.

Overall status: incomplete, not ready to represent the full requested feature set. No push, merge or distribution build performed. Captions-only candidate must not be described as complete YouTube watching.
