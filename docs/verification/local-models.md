# Local models

Settings > AI & accounts > Subscriptions > Local models talks to Ollama through the server
(`server/routes/local-models.ts`). Fixtures never reach the Ollama on the
machine: `launchVerificationServer` sets `OMB_OLLAMA_URL` to a closed port
(Ollama shows as not running) unless a programmatic caller passes a loopback
stand-in as `ollamaFixtureApi` (also accepted by `launchUi`'s
`fixtureOptions`).

## Route checks

`server/routes/local-models.test.ts` runs the routes against a stubbed Ollama
HTTP server: listing with details, cloud marks and users; streamed pull
progress summed across layers; cancel reaching Ollama when the page stops
reading; delete, including refusal while a bot uses the model; and refusals
when Ollama is stopped or not installed.

## UI checks

Start a loopback stand-in that answers `/api/version`, `/api/tags`,
`/api/pull` (NDJSON) and `/api/delete`, then call `launchUi([], process.env,
process, { ollamaFixtureApi: "http://127.0.0.1:PORT" })` from a scratch
script and drive it with the `ui` verbs from [Chat UI](chat-ui.md): open
Settings > AI & accounts, check the Installed list, open Get models, download
a suggested model and watch the progress bar, cancel a second download, and
remove a model through its confirmation. Evidence is the stand-in's request
log (pull, cancel, delete) plus `ui screenshot` captures.

Expected: Tools > Marketplace opens Settings > Marketplace on the Discover
tab, and Settings > Marketplace > Add-ons links back to it.
