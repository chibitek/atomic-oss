# Subscription plans: Mistral, Perplexity, MiniMax, Z.ai (2026-10-23)

Erick Grau asked for the four plans Settings > AI & accounts > Subscriptions showed as "Not
available yet". Each was checked against the vendor's own terms and docs on 2026-10-23. Atomic never
scrapes a consumer app, never pretends to be another client and never uses a plan where the vendor
does not allow it.

| Plan | Decision | How Atomic uses it | Sources |
| --- | --- | --- | --- |
| Mistral Le Chat Pro / Team, now **Vibe Pro / Team** | Supported | Mistral's own coding agent, run as `vibe-acp`, signed in with Vibe's delegated browser sign-in (built by Mistral for apps that host Vibe over ACP). The plan's allowance covers Vibe Code. | https://mistral.ai/pricing, https://docs.mistral.ai/vibe/code/cli/install-setup, https://docs.mistral.ai/vibe/code/cli/api-keys-profiles, https://github.com/mistralai/mistral-vibe/blob/main/docs/acp-setup.md |
| Perplexity Pro / Max | Not supported | None. The card says why. | https://www.perplexity.ai/help-center/en/articles/10354847-api-payment-and-billing, https://www.perplexity.ai/help-center/en/articles/11187416-which-perplexity-subscription-plan-is-right-for-you |
| MiniMax Coding Plan, now **M Plan** | Supported | An `sk-cp-` plan key on the MiniMax card, used on `https://api.minimax.io/v1` by the MiniMax engine. MiniMax says the key works in any tool that speaks its OpenAI- or Anthropic-compatible API. | https://platform.minimax.io/docs/m-plan/faq.md, https://platform.minimax.io/docs/m-plan/usage-rules.md, https://platform.minimax.io/docs/m-plan/other-tools.md |
| Z.ai GLM Coding Plan | Supported through Hermes Agent | Z.ai limits the plan to the tools it lists and penalises use elsewhere. Atomic's own engines are not listed; Hermes Agent is, so the plan key goes into Hermes and runs there. | https://docs.z.ai/devpack/usage-policy.md, https://docs.z.ai/devpack/faq.md, https://docs.z.ai/devpack/tool/others.md |

## Notes per plan

**Mistral.** Le Chat Pro and Team are now sold as Vibe Pro ($14.99 a month) and Vibe Team ($24.99 per
user a month), both with Mistral Vibe. One monthly allowance is shared by Studio, the API and Vibe
Code. Vibe signs in either through the browser (a Mistral account) or with a pasted key; Atomic uses
the browser sign-in, so the key Vibe receives is the plan's own and Atomic never sees it. Atomic
strips any `MISTRAL_API_KEY` from Vibe's environment: a user report (mistral-vibe issue #1055) says a
Studio key there was billed per use despite a plan. Live sign-in with a real Vibe Pro account has not
been tested yet.

**Perplexity.** The subscription includes no API credits (the old $5 a month Pro credit is gone), the
API is a separate pay-per-use service, and there is no official CLI or other way for another app to
use a Pro or Max plan. The card now says so and points to the API keys tab.

**MiniMax.** Plan keys are separate from pay-as-you-go keys; the two do not work in each other's
place. The plan's recommended model is `MiniMax-M3.1-Flash` (added to the MiniMax engine's list);
`MiniMax-M3` and `MiniMax-M2.7` also run on it. Dollar prices were not on MiniMax's pages.

**Z.ai.** The plan serves GLM-5.3 and GLM-5.3-Flash (older names are routed to them). Hermes finds
the Coding Plan endpoint for a plan key by itself (`hermes_cli/auth_zai_kimi.py`) and caches it in
`auth.json`; Atomic reads that, or `GLM_BASE_URL`, to tell the plan from a pay-per-use Z.ai key. The
China endpoint (`open.bigmodel.cn/api/coding/paas/v4`) counts too.

## Network

MiniMax and Z.ai are China-hosted. The office UniFi gateway's "Region Block" policy drops traffic to
CN addresses, so a live test from the office network can fail for that
reason, not because of Atomic. From this Mac on 2026-10-23, `https://api.minimax.io/v1/models` and
`https://api.z.ai/api/coding/paas/v4/models` both answered 401 without a key, as expected.
