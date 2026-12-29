# Permissions (Settings > Permissions)

Owner: Erick Grau. Added for 0.1.227 (Mochii: "Add Grok Bot-style Permissions and Auto-review rules").

One place for what bots may do without asking, modeled on Grok Bot's Settings > Permissions. Each bot's own
approval level (Ask, Edits, Approve for me, Full, Custom, Plan) and workspace GOD MODE (on by
default in the desktop app) still live where they were; this tab adds the person's own rules on top of them.

## What is on the tab

| Card | What it does | Where it is enforced |
|------|--------------|----------------------|
| App permissions | "Atomic follows the approval settings you choose for each app's tools". **Open apps** jumps to Settings > Marketplace > MCP servers, where each connected app keeps its own switches (for example "Skip approval for read-only tools"). | Existing MCP tool approval path (`server/mcp-tool-hints.ts`) |
| This computer: Open files and run tasks here | **Use each bot's level** (default, the behavior before this tab existed), **Always allow**, **Ask every time**, **Never allow**. Applies to host-control asks (`approvalScope: "local-computer"`: Cua Driver controlling this Mac or PC). | `server/permission-gate.ts` from `request.opened` in `server/index.ts` |
| Auto-review rules | Plain-English Allow / Ask / Block rules the person adds, edits, turns off, reorders and deletes. | `server/permission-gate.ts` |

Settings are saved at `DATA_DIR/permissions.json` (mode 0600) by `server/permission-settings-store.ts`.

## How a rule matches (Code-first lock)

A rule is the person's sentence plus fields that do the matching: **Applies to** (any action, shell commands, file
edits, reading files, web access, connected app tools, controlling this computer), optional **Matching words**
(case-insensitive, `*` matches anything, tested against the tool name and the provider's one-line summary, which for
a shell tool is the command) and, for connected app tools, an optional **App** (MCP server name). Typing the sentence
prefills those fields with deterministic keyword matching (`suggestRuleFromText` in
`shared/permission-settings.ts`); the person sees and can change every field before saving. No model runs at
runtime.

## Precedence

Whatever the order rules are listed in:

1. A **Block** rule, then This computer **Never allow**: the request is declined through the provider with no card,
   a chip says which rule blocked it, and the decision log records `auto-denied`.
2. An **Ask** rule, then This computer **Ask every time**: a card is shown even under Full access, GOD MODE, a GOD
   MODE run or a delegated Chief of Staff grant. The card says why (`approval.held.rule`,
   `approval.held.thisComputer`).
3. This computer **Always allow**, then an **Allow** rule: approved with a chip naming the rule, only when the bot's
   own level left the card for a person.

An Allow rule never answers what no grant may answer (`approval-grants.ungrantable`: questions, sandbox widening,
destructive, credential or spending actions), a GOD MODE hard limit, a chained or redirected shell command, host
control (only This computer's own Always allow does that), or a Team Room turn someone other than the owner asked for.
Questions are never decided by a rule.

## Who can change it

Only an Administrator (the desktop owner or an admin session), never a bot's token. `PUT /api/permissions` only
tightens. A change that lets bots do more without asking (a new or edited Allow, removing or turning off a Block or
Ask, a less strict This computer) is a grant like Full access or GOD MODE: the desktop app sends it over Electron's
private utility-process port after a native confirmation (`electron/permissions-trusted.cjs`), never loopback HTTP,
which a bot's own shell can reach. On a hosted or web client, loosening is not available.

## Not in Atomic yet

Grok Bot's tab also has **Messages** (read texts, send texts as you, send without asking) and **Network** (route the
bot's traffic through this computer, trusted certificates). Atomic has no Messages/iMessage integration and no
egress routing or trusted-certificate store today, so those cards are not shown: a toggle with nothing behind it would
be a fake setting. Each needs its own backend first:

- Messages: a macOS-only reader for `~/Library/Messages/chat.db` (Full Disk Access) and a sender through the
  Messages app, exposed to bots as tools; the three switches would then gate those tools at this same permission gate.
- Route traffic through this computer: an egress proxy that cloud computers (box, VPS) dial back through the desktop.
- Trusted certificates: a CA store that engine child processes (`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`) and cloud
  computers load on their next start.
