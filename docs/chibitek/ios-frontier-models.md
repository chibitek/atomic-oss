# Frontier model defaults and subscriptions on iOS

Status: built 2026-10-07. Code: `shared/frontier-model-defaults.ts` (the one
registry), `server/index.ts` (`frontierChoice`, used when a subscription bot
is made and when Atomic picks its model), the generated
`ios/Sources/CompanionCore/FrontierModelDefaults.swift`
(`pnpm gen:frontier-defaults`; `shared/frontier-model-defaults.test.ts` fails
when it drifts) and the phone's Settings > Frontier models
(`ios/App/PawView.swift`).

## Rule

Each dedicated frontier-provider bot (one per signed-in subscription,
[`subscription-bots.md`](subscription-bots.md)) starts on that provider's
latest flagship model at medium effort. macOS and Windows get it through the
server they both run; iOS reads the generated copy. It is a lookup table, not
a model call (code first, [`../locks/CODE-FIRST-NOT-AI-FIRST-2026-10-07.md`](../locks/CODE-FIRST-NOT-AI-FIRST-2026-10-07.md)).

- The flagship is used when the account offers it; otherwise the listed
  fallbacks in order; otherwise the old class-based choice stays.
- Medium effort is set only when the engine has a medium level, and only when
  the person has not set a workspace new-bot effort (theirs wins).
- A failover that asks for a given model class still walks the class ladder.
- A model the person picked for a bot is never replaced.

## Defaults (verified 2026-10-07)

| Provider | Model id | Effort | Sources |
| --- | --- | --- | --- |
| Claude (Anthropic) | `claude-opus-5-5` (fallback `claude-opus-5`) | medium | https://docs.anthropic.com/en/docs/about-claude/models/overview, https://code.claude.com/docs/en/model-config |
| ChatGPT (OpenAI) | `gpt-6-astra` (fallbacks `gpt-6.1-sol`, `gpt-6-sol`) | medium | https://platform.openai.com/docs/models, https://developers.openai.com/codex/models |
| Gemini (Google) | `gemini-3.8-flash`; Antigravity id `gemini-3.8-flash-medium` (fallback `gemini-3.1-pro-preview`) | medium (in the id on Antigravity) | https://ai.google.dev/gemini-api/docs/models, https://ai.google.dev/gemini-api/docs/latest-model |
| Grok (xAI) | `grok-4.7` (fallback `grok-4.6`) | medium | https://docs.x.ai/docs/models |
| Kimi (Moonshot AI) | `kimi-code/k3` (fallback `kimi-code/k3-256k`) | none: K3 has no medium level | https://platform.kimi.ai/docs/llms.txt, https://www.kimi.com/code/docs/en/kimi-code/models.html |
| Qwen (Alibaba Cloud) | not changed | not changed | https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/ |
| Cursor | not in the registry | | Cursor is multi-vendor; it has no single flagship |

Open points: Google's newest generally available top model is Gemini 3.8
Flash (its recommended model and the Antigravity default); the newest Pro is
still the 3.1 preview. Gemini CLI with Google sign-in may hide 3.8 Flash
behind an experiment flag, in which case the old default stays. Qwen's docs
list several current models without naming one flagship, so its default is
unchanged until one can be verified.

## Using a subscription from the iPhone

Atomic keeps provider accounts and API keys on the paired computer: a phone
may not change API keys (`companion/src/routes.ts`) and stores none. So the
phone reaches every subscription through the provider's own app on the
computer, which is allowed by every provider below. What each provider allows
for signing in to a consumer plan from a third-party phone app directly:

| Provider | Direct sign-in from a third-party app | What Atomic does | Sources |
| --- | --- | --- | --- |
| Anthropic | Not allowed: third-party developers may not offer claude.ai login or route requests through Free, Pro or Max credentials | Paired computer (Claude Code); pay-per-use through an Anthropic API key added on the computer | https://code.claude.com/docs/en/legal-and-compliance |
| OpenAI | Sign in with ChatGPT can share a Plus or Pro plan with open-source and locally run apps; paid or remotely hosted apps must request approval | Paired computer (Codex). On-phone Sign in with ChatGPT not built: Chibitek must first confirm eligibility or get approval | https://developers.openai.com/siwc/quickstart, https://developers.openai.com/siwc/token-sharing-open-source, https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt |
| Google | Not allowed: using Gemini CLI's Google sign-in from third-party software breaks Google's terms | Paired computer (Gemini CLI or Antigravity); Gemini API key on the computer for pay-per-use | https://github.com/google-gemini/gemini-cli/blob/main/docs/resources/tos-privacy.md |
| xAI | Partners only: SuperGrok and X Premium+ sign-in works in partner apps xAI announced | Paired computer (Grok CLI); xAI API key on the computer for pay-per-use | https://x.ai/news/grok-kilocode, https://docs.warp.dev/agents/inference/grok-subscription/ |
| Moonshot (Kimi) | Allowed through a Kimi Code API key meant for third-party tools | Paired computer (Kimi Code), or the Kimi Code key added on the computer | https://www.kimi.com/code/docs/en/ |
| Alibaba (Qwen) | Free OAuth sign-in ended 2026-04-15; the Coding Plan issues a plan key | Paired computer (Qwen Code), or the plan key added on the computer | https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/ |

The phone's Settings > Frontier models lists each provider with its default
model, whether that subscription is signed in on the computer (from
`GET /api/instances`) and the sentence above, with its sources.
