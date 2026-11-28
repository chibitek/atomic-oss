<!-- spec-to-ship: spec -->
# Subscription avatar generation

Erick requested on 2026-10-26 that generating bot avatars use existing
eligible subscriptions instead of requiring another API key. Include this
alongside the ongoing native Vault and brain-dump dictation work.

## Evidence

- Current AvatarImageGenerator only offers OpenAI, xAI and custom API routes.
- Both existing-bot and draft-bot generation call generateAvatarImage.
- Codex already emits assistant_image from imageGeneration completions.
- https://learn.chatgpt.com/docs/image-generation documents built-in images
  through signed-in Codex, charged against general Codex usage limits.
- https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations
  excludes image generation on its separate token-sharing route. Do not
  repurpose subscription credentials as Images API keys.

## Acceptance

1. Discover enabled, authenticated image-capable subscriptions; a text-only
   sign-in does not qualify. Prefer an eligible subscription by default.
2. The native Codex integration generates a real raster through existing
   account configuration, without reading, copying or changing token storage.
3. Isolated image execution has no personal chat context, shell, file-edit,
   browser, account connectors or delegation tools. Cancel on deadline.
4. Existing and draft bot routes use the same selection and validation.
5. Show a simple direction field and Generate button when eligible; API
   connections remain an explicit alternative. Never silently fall back to
   API billing after subscription failure.
6. Recheck account eligibility on submit, handle quota/sign-in failures,
   validate returned raster bytes, preserve concurrent avatar edits.
7. Verify isolated protocol, routing and UI tests, plus an actual generated
   image before claiming subscription generation works. No release implied.

## Current evidence

Subscription selection, bounded native Codex execution, both HTTP routes and
the UI are connected. Explicit API selection is preserved through draft bot
creation. Subscription failures do not fall through to saved API billing.

On 2026-10-26 a real signed-in ChatGPT Codex session generated a 1,355,144-byte
PNG without an API key. The image was visually inspected. The native tool
dispatcher must remain enabled; shell, browser, connectors and delegation
are disabled. The isolated renderer fixture also passed generation, hidden
key-entry controls, explicit subscription routing and API opt-in.

The native session reads the subscription's model catalog selection; no
runtime LLM is used for routing. Image generation calls a model because
deterministic code cannot synthesize the requested original raster artwork.
