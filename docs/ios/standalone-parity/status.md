# This iPhone: chat that behaves like the providers' own apps

2026-11-24. Requested by Erick: the phone's own session should work like a regular Claude,
ChatGPT or Grok chat, with no computer to sync to, on cloud subscriptions.

## In this change

- Cloud replies stream word by word for every provider format (Messages, Chat Completions,
  Responses), not only Ollama. A provider that ignores `stream` and returns one JSON reply is
  still read. Only answer text is shown: reasoning and bookkeeping events are ignored, and an
  error event ends the turn without showing the provider's error body. Text that arrived
  before a mid-stream failure is kept.
- Standing instructions go in each protocol's own instructions field instead of being glued
  onto the person's message: who the assistant is, the current date and time zone, and any
  Add-on instructions. Ollama keeps the old placement because its client has no system field.
- With tools on (Nexus, Mochii, MCP, skills), the final answer now streams too. Replies that
  open with `{` may be tool requests and are not streamed.
- Fixed on main as found: iPhone What's New and the app's release-notes build step ignored the
  `changed` section, so 0.1.212 notes counted as empty and the iPhone app failed to build.
  The provider count test expected 12 providers; the catalog has 19.

## Subscription sign-in, checked 2026-11-24

- ChatGPT plans: OpenAI's Sign in with ChatGPT lets participating apps use a person's plan.
  Commercial access is by OpenAI's selection. Application drafted for Erick's review; nothing
  submitted. https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites
- Claude plans: not allowed. Third-party products may not offer Claude.ai sign-in or route
  requests through consumer-plan credentials. API keys only.
  https://code.claude.com/docs/en/legal-and-compliance
- Grok plans: no third-party sign-in program found. API keys only.
- GitHub Copilot: not ported. The desktop driver (server/drivers/github-copilot.ts) defaults
  to another application's OAuth client ID and calls an undocumented token endpoint. That is
  the borrowed-identity pattern this work ruled out in October (../provider-parity/status.md).
  A phone version needs Chibitek's own registered GitHub app and GitHub's confirmation that
  third-party Copilot inference is allowed.

## Verification

- CompanionCore: 850 tests, 0 failures (1 skipped, pre-existing). New: PhoneStreamingTests
  (5), covering instruction placement, event parsing, streaming through an isolated transport,
  JSON fallback and mid-stream failure.
- scripts/test_ios_release_notes.py: 2 passed.
- iPhone simulator app build: succeeded.
- check-ratchets: file-size OK; two `any` findings are in desktop files untouched here and
  fail the same way on main.
- Not yet done: a live streamed reply from a paid provider on a device, and TestFlight.
