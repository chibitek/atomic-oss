# What runs where, and which accounts Atomic needs

For Chibitek staff. Atomic is internal only today; this page says what runs on
your own computer, what Atomic contacts on the network, and which accounts each
part needs. The detailed list, with every switch, is "Outbound connections" in
the [Atomic guide](chibitek/README.md#outbound-connections).

**No chieOS account is needed to open Atomic.** Signed out, the setup wizard
simply asks for your name (`src/lib/setup-wizard.ts`). You do need at least one
engine you can sign in to, and a chieOS (Stiki) sign-in for Mochii, Nexus and the other chieOS apps.

## On your computer

| Part | Where it runs | Notes |
|---|---|---|
| Desktop app (Electron and React) | Your Mac, Windows PC or Ubuntu desktop | `src/`, `electron/` |
| Harness server and engine drivers | Your computer, `127.0.0.1:8799` only | `server/` |
| Engines (Atomic Engine, `claude`, `codex`, `grok` and the others) | Your computer, as the engine's own CLI, with your user's privileges | Each asks the permission broker before risky actions |
| Data, settings, transcripts | `~/.atomic-app` | The desktop app keeps sign-in tokens and keys in `credentials.bin`, encrypted with the system keychain |
| Dictation | Your computer | Audio and text stay on the machine (see the guide) |
| iPhone companion | Your phone, paired over the office network, Tailscale or a manual address | `ios/` |

## What Atomic contacts

| Service | When | What it gets | Account |
|---|---|---|---|
| Your engines' providers (Anthropic, OpenAI, xAI and others) | Every turn on that engine | Your prompts, files you attach, tool results | Your own subscription or API key, signed in through that engine's CLI. **At least one is required.** |
| Chibitek update feed (Supabase Storage `atomic-updates`) | 15 seconds after launch, then hourly; downloads only when you press the button | The request for the update yml and the package | None (public-read, unlisted path) |
| Stiki (`auth.example.invalid`) | When you choose Sign in with chieOS | The sign-in exchange; tokens stay in `credentials.bin` | Work Google or Microsoft account of any chieOS subscriber. Optional to open the app |
| Mochii (`mochii-mcp.example.invalid`) and Nexus (`api.nexus.example.invalid`) | When a bot uses their tools | What that tool call sends | Your Stiki sign-in |
| Chibitek Gateway (LiteLLM on Railway) | Only for key-based models, the last resort | Those turns' prompts and replies | A Gateway key, with per-person budgets. Optional |
| Model class data (Artificial Analysis, Hugging Face datasets server) | Weekly, or when you press Refresh now; off with `OMB_MODEL_LEVELS_REFRESH=0` | One request each, no personal data | None (Artificial Analysis only with its key) |
| GitHub releases API | Daily add-on update checks; off with `OMB_ADDON_UPDATE_CHECKS=off` | One request per add-on | None |
| Jev answer checks (TypeSafe) | Off by default | Scrubbed request and reply text after a failover | A TypeSafe key |
| Engine installers, npm (Reticle), Hugging Face (speech model), Chrome for Testing, GitHub imports you paste | Only when you use that feature | The download request | None |
| Box cloud desktop | Never, unless a Box key is set | That computer's work | A Box key (paid) |

## Off in Atomic

Usage analytics (removed), the upstream OpenMausBot update feed, the hosted
account and tunnel control plane and its `*.openmausbot.com` companion
endpoints, the organisation portal and company backups, the community
template library and the bot directory are off. Details and the switches that
could point them at a Chibitek service are in the
[Atomic guide](chibitek/README.md#outbound-connections).
