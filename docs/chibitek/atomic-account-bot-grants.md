# Atomic account grants for bots (design)

Status: **shipped as the default.** Erick decided 2026-10-15 that the intended
mode is **all-company-bots**; the code default is now all-company-bots and
`oauthAccounts.botGrant=opt-in` remains the per-workspace escape hatch.
No change to how refresh tokens are stored (desktop vault / encrypted file).

## Goals

1. Every company bot on every engine uses Erick's non-personal Google and Microsoft accounts by default.
2. When Atomic covers Google or Microsoft, bots must not see competing vendor connectors (Claude Gmail, Outlook, …).
3. Keep Personal accounts Private-Bot-only.

## Decision (Erick, 2026-10-15)

| Policy | Role |
| --- | --- |
| **all-company-bots** | **Default mode.** Every company bot may use every non-personal connected account. An explicit `bot.accounts` allowlist still restricts. Private Bot unchanged (Personal accounts only, opt-in among those). |
| **opt-in** | Legacy mode, kept as a config escape hatch. Each bot's Settings → Access must enable each account. |

Personal stays Private-Bot-only. Company bots never receive accounts marked Personal.

## Restrict a workspace (escape hatch)

```http
PATCH /api/config
{ "oauthAccounts": { "botGrant": "opt-in" } }
```

Revert with `"botGrant": "all-company-bots"` or omit the field.

## Related

- Routing / missing-permission clarity / Claude connector hide: PR #271
- Runtime expansion (this PR): does not rewrite stored `bot.accounts` unless the person sets an allowlist
