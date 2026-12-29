# Model privacy labels

Each provider account and each model in the picker carries one data label. It says what the provider's own terms allow it to do with a prompt. The table lives in `shared/model-privacy.ts`, with the source page and read date for every entry. A test fails when a provider is added without an entry. Second interview scope, item 3a (2026-11-24).

## Labels

| Label | Shown as | Means |
| --- | --- | --- |
| `local` | Local | The model runs on a local model server (Ollama, LM Studio, oMLX, EXO, Unsloth). The prompt does not go to an AI company. Set from where the model runs, never from the table. |
| `contract` | No training (contract) | The provider's business terms, or the data addendum they bring in, say it will not train on prompts or replies. It still sees them and may keep abuse logs. |
| `promise` | No training (policy) | The provider's own docs say it does not train by default, but as a published policy or a setting, or it routes to other companies whose terms differ. |
| `mayTrain` | May train on data | The terms let the provider keep or train on prompts unless a setting or plan says otherwise (consumer plans, free tiers). |
| `unreviewed` | Not reviewed | Nobody has read this provider's terms for Atomic yet. Treated as unknown, never as safe. Custom endpoints with no provider account land here too. |
| `hardwareProven` | Hardware-proven | Reserved. Only a per-turn attestation check could set it, and Atomic has none today. |

## What the labels do not claim

- No provider in Atomic is hardware-proven. Confidential-inference providers (Tinfoil, Privatemode, NEAR AI, Phala, Prem) run open-weight models only, and a plain HTTPS call to them skips attestation. They would need their attesting proxy or SDK and a check that fails closed (item 3b, later) before any label could say so.
- A sign-in engine is labelled by its consumer plan. A Team, Business or Enterprise plan on the same engine may have better terms; the label stays at the plan Atomic can confirm.
- Labels are about training and retention terms, not about encryption, HIPAA or SOC 2.

## Table (read 2026-11-24)

| Provider | Label | Source |
| --- | --- | --- |
| Claude subscription (`claude`) | mayTrain | [source](https://www.anthropic.com/news/updates-to-our-consumer-terms) |
| ChatGPT (Codex) (`codex`) | mayTrain | [source](https://openai.com/policies/how-your-data-is-used-to-improve-model-performance/) |
| Grok subscription (`grok`) | mayTrain | [source](https://actcomp.de/en/compare/grok-xai-vs-mistral-le-chat) |
| Google Gemini (`gemini`) | unreviewed | none yet |
| Kimi Code (`kimi`) | unreviewed | none yet |
| Factory Droid (`droid`) | unreviewed | none yet |
| Anthropic API (`anthropic`) | contract | [source](https://www.anthropic.com/legal/commercial-terms) |
| OpenAI API (`openai`) | contract | [source](https://developers.openai.com/api/docs/guides/your-data) |
| Meta Muse API (`meta`) | unreviewed | none yet |
| Perplexity API (`perplexity`) | unreviewed | none yet |
| Qwen Coding Plan (`qwenCodingPlan`) | unreviewed | none yet |
| MiniMax M Plan (`minimaxPlan`) | unreviewed | none yet |
| Z.ai GLM Coding Plan (`zai`) | unreviewed | none yet |
| GitHub Copilot (`githubCopilot`) | mayTrain | [source](https://github.blog/news-insights/company-news/updates-to-github-copilot-interaction-data-usage-policy/) |
| xAI API (`xai`) | promise | [source](https://docs.x.ai/docs/faq/security) |
| Mistral API (`mistral`) | mayTrain | [source](https://legal.mistral.ai/terms/commercial-terms-of-service) |
| OpenRouter (`openrouter`) | promise | [source](https://openrouter.ai/docs/guides/privacy/provider-logging) |
| Hugging Face (`huggingface`) | promise | [source](https://huggingface.co/docs/inference-providers/security) |
| DeepSeek (`deepseek`) | mayTrain | [source](https://cdn.deepseek.com/policies/en-US/deepseek-terms-of-use.html) |
| Together AI (`together`) | promise | [source](https://docs.together.ai/docs/privacy-and-security) |
| Fireworks AI (`fireworks`) | promise | [source](https://docs.fireworks.ai/guides/security_compliance/data_handling) |
| Groq (`groq`) | contract | [source](https://console.groq.com/docs/legal/services-agreement) |
| Cerebras (`cerebras`) | contract | [source](https://www.cerebras.ai/terms-of-service) |
| Amazon Bedrock (`bedrock`) | contract | [source](https://docs.aws.amazon.com/bedrock/latest/userguide/data-protection.html) |
| Azure OpenAI (`azureOpenai`) | contract | [source](https://learn.microsoft.com/en-us/azure/foundry/responsible-ai/openai/data-privacy) |
| Google Vertex AI (`vertexAi`) | contract | [source](https://cloud.google.com/security/compliance/ai-trust-and-transparency) |
| Ollama Cloud (`ollamaCloud`) | unreviewed | none yet |
| Nous Research (`nous`) | unreviewed | none yet |
| OpenCode Go (`opencodeGo`) | unreviewed | none yet |
| OpenRouter (free models) (`openrouterFree`) | mayTrain | [source](https://openrouter.ai/docs/guides/privacy/provider-logging) |
| Google AI Studio (free tier) (`googleAiStudioFree`) | mayTrain | [source](https://ai.google.dev/gemini-api/terms) |
| Groq (free tier) (`groqFree`) | promise | [source](https://console.groq.com/docs/your-data) |
| Cerebras (free tier) (`cerebrasFree`) | contract | [source](https://www.cerebras.ai/terms-of-service) |
| NVIDIA NIM (free tier) (`nvidiaFree`) | mayTrain | [source](https://assets.ngc.nvidia.com/products/api-catalog/legal/NVIDIA%20API%20Trial%20Terms%20of%20Service.pdf) |
| Pollinations (no sign-up) (`pollinationsFree`) | mayTrain | [source](https://pollinations.ai/privacy) |
