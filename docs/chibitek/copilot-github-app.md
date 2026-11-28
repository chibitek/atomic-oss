# A Chibitek-owned GitHub app for Copilot sign-in

Status: prepared, **not registered**. Registering is Erick's step, in the chibitek org.

## Why
Atomic's Copilot sign-in (`server/drivers/github-copilot.ts`) uses the public VS Code Copilot
client id (`Iv1.b507a08c87ecfe98`) and swaps the GitHub token at `api.github.com/copilot_internal/v2/token`.
That endpoint is undocumented and only accepts tokens minted by GitHub's own allowlisted apps; a
token from any other app (Chibitek's included) gets HTTP 404 there. Hermes hit exactly that
(NousResearch/hermes-agent#16551, 2026-04).

GitHub's supported route for third-party apps is the **Copilot SDK** (`@github/copilot-sdk`), which
takes a user token from your own OAuth App or GitHub App (`gho_` or `ghu_`), billed to that user's
Copilot plan (docs.github.com/en/copilot/how-tos/copilot-sdk/setup/github-oauth). So the switch has
two halves:

1. Register the Chibitek app (below) and set its client id in Atomic.
2. Move the Copilot account from the `copilot_internal` exchange to the Copilot SDK (follow-up PR).
   Until then, setting a Chibitek client id makes sign-in succeed but the plan check fail.

The client id is already configurable: the `ATOMIC_GITHUB_COPILOT_CLIENT_ID` environment variable.
Without it Atomic keeps the VS Code id.

## Option A (simplest): an OAuth App with device flow
Open **https://github.com/organizations/chibitek/settings/applications/new** and enter:

| Field | Value |
| --- | --- |
| Application name | Chibitek Atomic |
| Homepage URL | https://example.invalid |
| Application description | Use your own GitHub Copilot plan from Atomic. |
| Authorization callback URL | https://example.invalid/atomic/github/callback (unused by device flow, required by the form) |
| Enable Device Flow | **checked** |

Register, then copy the **Client ID**. Device flow needs no client secret; don't generate one.

## Option B: a GitHub App (finer permissions, recommended by GitHub)
Manifest: `docs/chibitek/copilot-github-app.manifest.json` (no repository permissions, no webhook).
GitHub's manifest flow needs a form POST, so the quickest path is the same settings by hand at
**https://github.com/organizations/chibitek/settings/apps/new**:

| Field | Value |
| --- | --- |
| GitHub App name | Chibitek Atomic |
| Homepage URL | https://example.invalid |
| Callback URL | https://example.invalid/atomic/github/callback |
| Expire user authorization tokens | checked (Atomic must then refresh; part of the SDK follow-up) |
| Request user authorization (OAuth) during installation | unchecked |
| Enable Device Flow | **checked** |
| Webhook > Active | unchecked |
| Permissions | none (repository, organization and account: No access) |
| Where can this GitHub App be installed? | Any account |

Copy the **Client ID** (starts with `Iv23`).

## Then
Send the client id (not secret) to whoever does the SDK follow-up. It goes in
`ATOMIC_GITHUB_COPILOT_CLIENT_ID` for testing and becomes the built-in default once the SDK path ships.
