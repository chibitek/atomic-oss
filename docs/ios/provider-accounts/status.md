# Provider accounts and Meta Muse

Work: Mochii b1a4b941-1321-41eb-9512-6237d5cb6836. Requested scope: all Atomic platforms, both subscriptions and API/token options.

## Implemented in this branch

Meta Muse API is a shared account provider, using the existing desktop OpenAI-compatible runtime on macOS, Windows and Linux. The fixed endpoint is https://api.meta.ai/v1, with muse-wonder-1.0 as the default. Contributor models are never selected by default. This is source support, not proof of a published desktop installer or live paid inference.

The phone account catalog is generated from the desktop account and subscription registries with `node scripts/gen-phone-providers.ts`. It includes Anthropic, OpenAI, Meta, Perplexity, Qwen Coding Plan, xAI, Mistral, Ollama Cloud and OpenCode Go. Subscription entries without a supported direct phone transport are explicitly unavailable. No borrowed subscription credentials or client IDs are used.

Credentials use the existing Keychain facade and never go into conversation files. Requests use fixed HTTPS provider origins, refuse redirects, bound request/response sizes and keep provider error bodies out of UI text. Native inference supports Messages, Chat Completions and Responses protocols; Ollama retains its existing streaming transport. Other providers return the completed text reply. This change does not introduce new runtime AI calls except the user's explicit chat inference, whose answer cannot be produced by deterministic code.

A provider switch keeps the thread and draft. A conversation that used multiple credentials requires all those credentials to remain available. Removing an account hides its conversations; restoring the same credential restores access. No history is deleted by removing an account. Credential rotation and native consumer subscription OAuth are not implemented by this change.

## Verification

- Registry and generated-catalog checks: 8 passed.
- CompanionCore: 626 tests passed, including cross-provider continuity and account isolation, request origins/authentication, input bounds and response parsing.
- Isolated existing OpenAI-compatible runtime fixture: passed, including its tool round trip. No live app mutations or paid provider requests.
- Typecheck, lint, strict copy checks: passed.
- iPhone simulator app build: succeeded. Account-picker UI regression passed with TEST SUCCEEDED, including Meta Muse navigation, secure key entry, cancellation and return to the chat.
- No expanded-provider TestFlight build or desktop release has been published yet.

## Still open

Native Claude, ChatGPT and Grok consumer subscription sign-in requires a supported third-party registration/authorization path. An existing desktop CLI sign-in does not authorize token reuse on iPhone. See ../provider-parity/status.md for the official references and restrictions.

Meta Muse Code subscription execution needs a native Muse Session Protocol adapter. Meta documents `muse serve` and the official zero-dependency SDK; this is not ACP. Do not guess an ACP launch command or label the subscription connected based only on its catalog row. Source: https://meta-models.github.io/muse-code-sdk/1.4/ and https://dev.meta.ai/docs/muse-code . The API-key option is independent of that work.

Live provider replies, signed distribution and device-level testing remain necessary before claiming all-platform delivery.

## Settings navigation and provider links (2026-10-31)

In the This iPhone workspace, account setup lives under Settings > On this device > AI & accounts, without requiring a paired computer. The page uses Settings' navigation stack. The chat model menu only selects existing accounts/models and refreshes models.

The shared account registry remains the source of the generated iOS catalog. Link review corrected these destinations:

- OpenCode Go: https://opencode.ai/go (requested by Erick; official plan page).
- Anthropic keys: https://platform.claude.com/settings/keys (the old console URL redirects here).
- Perplexity keys: https://console.perplexity.ai/project/keys (linked by https://docs.perplexity.ai/docs/admin/api-key-management).
- Qwen plan key: https://modelstudio.console.alibabacloud.com/ap-southeast-1/subscription/coding-plan (linked by https://www.alibabacloud.com/help/en/model-studio/coding-plan).
- Factory plans: https://factory.com/pricing (the old factory.ai URL redirects here).

The remaining key and displayed plan URLs were checked against the providers' public pages. MiniMax's plan-key destination is confirmed by https://platform.minimax.io/docs/m-plan/faq; Ollama's by https://docs.ollama.com/api/authentication; Mistral's by https://docs.mistral.ai/getting-started/quickstarts/studio/activate-and-generate-api-key. Sign-in redirects and JavaScript-only consoles were not treated as proof of signed-in account access. No credentials were submitted, keys generated, or paid requests made.
