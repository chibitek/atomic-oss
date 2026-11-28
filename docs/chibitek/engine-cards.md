# Engine cards: keys, Terminal and CLI paths

![Ollama Cloud key card and an install card](images/engine-cards.png)

Settings > AI & accounts has these tabs: Subscriptions, API keys, Classes &
failover, Google & Microsoft, Connected assistants. Every engine card and
every message that sends you somewhere names one of them. ("AI providers" was
the old name of this group; only the search keywords still know it.)

## Key-only engines

Ollama Cloud, Mistral and the OpenAI-compatible connection (Ollama by default)
have nothing to install. Their driver declares `install.key`
(`server/contracts.ts`) instead of a command, and the card shows:

- a masked key field with Save and Test (`src/components/EngineKeyPanel.tsx`),
- a Team (Company) or Personal choice,
- a Get a key link (for Ollama: https://ollama.com/settings/keys),
- All keys in Subscriptions / API keys, which opens that tab, scrolls to the
  provider's own key row and focuses it (`toggleAppSettings` with `focus`,
  `src/lib/settings-focus.ts`).

There is no Terminal button and no command box on these cards. When no key is
saved, the red line says where the key field is
("Paste one in Settings > AI & accounts > Subscriptions, in the key field on
the Ollama Cloud card"), never an environment variable.

### Team and personal keys

`src/lib/engine-key.ts` decides where a key goes:

| Choice | Saved as | Used by |
| --- | --- | --- |
| Team (Company) | the workspace key: `ollamaCloudApiKey`, `mistralApiKey` or `openaiCompatApiKey` in `credentials.bin` | the Company engine, for company bots |
| Personal | a Personal account of the same provider: `instanceKeys[<account id>]` in `credentials.bin` | only the Private Bot |

`credentials.bin` is encrypted with Electron `safeStorage`, whose key lives in
the macOS Keychain (Windows: DPAPI). The two entries never overlap, so saving
one cannot replace the other. The choice starts on the engine's own owner.
Without the desktop shell (browser development, a hosted server) the same
routes go through the server API, which keeps them in its own 0600 files
(team keys in `config.json`, account keys in `instance-keys.json`). Keys are write-only: the UI never reads one back and nothing logs one.

Before saving, a key is checked in code: a pasted `Bearer ` prefix is dropped,
and a key with spaces inside or an impossible length is refused with a reason.
Test sends one read-only request (the provider's model list) with the draft or
the saved key, on the route that will use it.

### OpenAI organization and project

For an OpenAI team key, the OpenAI-compatible connection takes an optional
organization id (`org-...`) and project id (`proj_...`). They are sent as the
`OpenAI-Organization` and `OpenAI-Project` headers on turns, model listing and
Test (https://developers.openai.com/api/reference/overview). They are not
secrets and are shown back. Anthropic, xAI, Mistral and Ollama keys carry
their workspace or team themselves, so those cards have no extra fields.

### Ollama Team

Ollama's public docs (checked 2026-10-07) cover API keys sent as
`Authorization: Bearer` (https://docs.ollama.com/api/authentication,
https://docs.ollama.com/cloud) and `ollama signin` for the Ollama app and CLI
on the same machine (https://docs.ollama.com/cli). The OpenAPI spec
(https://github.com/ollama/ollama/blob/main/docs/openapi.yaml) mentions teams
only as `scope=team` on `GET /api/usage` for team admins. There is no
documented OAuth or sign-in flow for other apps and no endpoint that lists a
person's organizations. So Atomic ships the team key path only: paste a key
from the Team's API keys page and keep the choice on Team (Company). A Sign in
with Ollama button and an organization picker are not built; they would need
endpoints Ollama has not published.

## Engines with an install command

Every built-in driver's `install.command` and `install.signInCommand` is a
real one-line command or absent (`shared/engine-commands.ts`, enforced by a
test over every driver). Steps that are not commands live in
`install.instructions` (Apple Intelligence) and show as text.

On macOS, Open install in Terminal opens a new Terminal window and runs the
command there (`electron/terminal-launch.mjs`). The desktop shell only runs a
command that this computer's own server declares for an engine on this
platform; anything else is copied and a blank Terminal opens, as before. The
command reaches AppleScript as an argument (`do script (item 1 of argv)`),
never spliced into the script, so quotes or AppleScript inside it cannot
escape. macOS asks once for permission to control Terminal
(`NSAppleEventsUsageDescription`); if that is denied, Atomic falls back to
copy and a blank Terminal. Windows and Linux keep copy and a blank terminal.

## CLI path

Each engine's card shows its CLI path under CLI path and updates:

- the path you set, with Reset; or
- the binary Atomic found by itself, marked Found automatically; or
- what it looked for and where, when nothing was found.

Detection (`detectCliPaths` in `server/env-path.ts`) looks on the PATH a turn
uses, which already includes `/opt/homebrew/bin`, `/usr/local/bin`,
`~/.local/bin`, nvm, Volta, Bun and the other known install folders, then
inside installed apps (`/Applications/*.app/Contents/Resources/app/bin` and
`Contents/Resources/bin`, never `Contents/MacOS`). Set CLI starts on the
detected binary and still takes any other path or wrapper. This applies to
every engine with a binary; key-only engines have no CLI row.
