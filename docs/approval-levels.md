# Approval levels

Approval levels belong to a bot and apply to its next provider turn, including
when that provider resumes an existing native thread. Each level is one of the
provider's own permission modes, passed through. OpenMausBot does not judge an
action itself: there is no app-side allowlist, classifier, or pattern rule. A
native tool request that reaches you is one the provider left for you. In Full
Access, OMB also applies its own configuration tools without another approval.

| Level | Behavior |
| --- | --- |
| **Ask for approval** | Requests approval for commands and file changes, the way the provider's supervised mode does. |
| **Auto-accept edits** | Approves file edits automatically; other actions can still require approval. Offered where the provider has such a mode (Claude, Grok, Antigravity). |
| **Approve for me** | Uses the provider's automatic review on Codex, Claude, Cursor, and Grok to approve routine actions and ask about others. Providers without an equivalent fall back to asking. |
| **Full access** | Enables the provider's permissive mode for commands, edits, and selected-computer actions, including potentially destructive or sensitive work. Residual native permission prompts are answered for you. OMB profile changes, routine actions, team setup, bot deletion, and enabled skill authoring apply without a second approval. Peer-review prompts are skipped within the bot's authorized scope. Delegation uses the receiving bot's setting, never the sender's — except from a Chief of Staff with Full access (below). Actual questions and missing credentials still need your input. |
| **Custom (`config.toml`)** | Codex only. OpenMausBot reads and reapplies the effective approval and sandbox settings from your Codex configuration. |

Full access is an elevated-risk standing approval. Custom is enabled only through the packaged desktop app’s private process channel.
Full access can also be confirmed by an Administrator’s paired iOS device
connected to the packaged desktop server. A loopback caller cannot use that
remote confirmation route. In development, standalone web, and remote pages the
level picker hides Custom and lists Full access (labelled GOD MODE, always the
first row) as not selectable, with the reason and where it can be turned on.
The same row is checked whenever GOD MODE is in force, by the workspace switch
or by the conversation's own level, and the saved level is then labelled as the
one used when GOD MODE is off. Full access does not bypass operating
system privacy controls, authentication, CAPTCHA or MFA, service permissions,
or workspace/team ownership and computer-sharing grants. Full Access controls
approval prompts; it does not sign in for you, enable a feature you disabled,
or grant another bot access to a different workspace.

The packaged desktop app starts with the workspace GOD MODE switch on, so every
conversation bypasses permission prompts until a person picks another level for
it, for its bot, or turns the switch off (see
[GOD MODE](chibitek/README.md#god-mode)). Below, "the effective setting" is the
level in force after that.

The effective setting belongs to the source conversation. An existing Ask
thread remains Ask even if the bot default is Full; a Full thread works without
these extra prompts even if the bot default is Ask. Ask, Auto, and Custom retain
their existing OMB configuration review cards. Full actions return an applied
result and leave a settled receipt, so the bot continues in the same turn.
Invalid input, unavailable services, or failed writes return errors, not a
request to approve again. An expired native permission request is not turned
into another Allow/Deny card.

A turn a webhook, a routine, or another bot started runs in the bot's level
like any other turn. The decision log records that nobody was at the keyboard
when such a turn asked.

### A Chief of Staff's Full access covers the work it delegates

Approvals were where a team's owner spent their day: every teammate a Chief
handed work to stopped that work to ask the owner, one card every few
minutes, across the whole team. So a **Chief of Staff with Full access passes
that access on**. Work it delegates from a Full-access conversation —
`delegate_bot`, and `coordinate_bots` into a teammate's thread — runs with
Full access whatever the teammate's own level, for as long as the Chief's
conversation keeps Full access. Nothing is saved on the delegated thread: each
turn, and each permission answer, checks the Chief's conversation at that
moment. Put the Chief back to Ask or Auto and the teammate's next turn in that
thread runs at the teammate's own level; give the Chief Full access again and
its next delegation runs Full again. A later delegation from an Ask
conversation into the same shared thread also ends it. The thread opens with a
line saying where the access comes from ("Full access from Clive, a Chief of
Staff, for as long as Clive has it"), and its level chip keeps showing the
teammate's own level. A thread that an older version saved as Full for a
delegation is put back to Ask once, when the app starts. Work a Full-access
Chief hands out inside a room runs Full for that turn. The teammate's own
default and its other conversations do not change; a teammate whose engine
has no Full mode keeps its own level; an ordinary bot's delegation still uses
the recipient's setting; a Chief delegating from an Ask conversation passes
nothing on. Questions and missing credentials still reach you.

## Answering a request

Approve or deny requests in the conversation to let the bot continue. **Allow
once** answers this request only. **Always allow this session** hands the
provider its own remembered approval: Claude receives its suggested permission
rules, and ACP agents such as Grok receive their `allow_always` option, or the
driver repeats your answer for that exact operation until the native session
ends. OpenMausBot keeps no standing grant for a provider's tool. It is not
offered for computer control or for a sandbox change.

Auto-accept edits and Ask card whatever the provider asks about. Approve for
me cards whatever the provider's reviewer leaves for you, with the note "The
provider requires your approval for this action." A sandbox widening is held
in every level but Full.

### When the native reviewer never starts

Claude Code accepts `--permission-mode auto` for every model and, when auto
mode is unavailable to the session, starts in Manual without an error. On
Claude Code 2.1.266 that is the case for Claude Haiku 4.5 and Sonnet 4.5,
and for any organization that set `disableAutoMode`. In that session the bot
asks before each action. The Claude driver reads the mode the session actually
runs in from the CLI's `init` frame; when Approve for me was requested and the
session runs Manual, the chat shows one notice per session naming the model.
Choose a model the reviewer supports, Auto-accept edits, or Full access to
stop the prompts.

### Antigravity: Ask, Edits, or Auto (full access)

For Antigravity, the composer and bot settings offer **Ask for approval**,
**Auto-accept edits** (its native `auto_edit` mode), and **Auto (full access)**.
Auto enables native `yolo` mode and automatically approves remaining
tool-permission requests for commands, edits, and computer actions, without an
automatic reviewer. The composer chip reads **Auto**. This uses the existing
Full access grant and confirmation, not a separate permission setting, and
applies to every model in that Antigravity instance, including Gemini.

Choose Auto explicitly in the local packaged desktop app. Old Antigravity
`auto` / `autoApprove` settings still behave as Ask and are displayed as Ask;
they never become unrestricted access on upgrade. Switching back to Ask
restores prompts on the next turn. Questions and missing-credential forms
still require an answer. A Chief or
teammate can delegate work to this bot without downgrading its explicit Auto
(full access) grant. It does not enable Auto on any other bot.

## Provider mappings

| Provider | Ask | Auto-accept edits | Auto | Full access |
| --- | --- | --- | --- | --- |
| Codex | `on-request` approvals, `workspace-write` sandbox, you review | not offered (Ask already writes in the workspace) | same sandbox, native `auto_review` reviewer | `never` approvals, `danger-full-access` sandbox |
| Claude | Native `default` | Native `acceptEdits` | Native `auto` | Native `bypassPermissions` |
| Cursor | Native default | not offered | Native `--auto-review` | Native `--force` |
| Antigravity | Native `default` | Native `auto_edit` | Legacy `auto` behaves as Ask; UI Auto selects Full access | Native `yolo` plus automatic approval of remaining tool-permission requests; shown as Auto |
| Grok Build | Native `default` | Native `acceptEdits` | Native `--permission-mode auto`; availability of Grok's reviewer depends on its feature rollout | Native `bypassPermissions` plus automatic approval of remaining tool-permission requests |
| OpenCode | Ask | not offered | Ask | Approve individual ACP permission requests, never task questions |
| Qwen Code | Native `default` | Native `--approval-mode auto-edit` | Native `--approval-mode auto` (Qwen's LLM classifier approves safe actions, blocks risky ones) | `--yolo`, plus automatic approval of remaining ACP permission requests |
| Gemini CLI | Native `default` | Native `--approval-mode auto_edit` | Ask (no reviewer) | `--yolo`, plus automatic approval of remaining ACP permission requests |
| Other/custom engines | Ask | not offered | Ask | Not offered until a provider mapping is implemented |

These settings apply on each turn, including resumed conversations. Switching
to a different provider while elevated requires leaving Full/Custom first;
choose Ask. Switching models within Antigravity keeps the selected level.
Native modes require a CLI version that supports them; OpenMausBot does not
silently substitute unrestricted access when a mode is rejected.

### Read-only integration tools

OpenMausBot's built-in agents MCP server describes nine scoped reads with
explicit read-only, non-destructive, idempotent, closed-world metadata:
`list_bots`, `list_rooms`, `list_threads`, `check_delegation`, `wait_delegation`,
`session_search`, `session_read`, `list_routines`, and `skills_list`.
Session recall still enforces own-bot access and records its existing room
disclosure audit. These hints do not grant access to another bot's conversations.
Writes, credential requests, proposals, and third-party tools do not inherit
these hints. The metadata is available to every engine using this integration;
whether an engine consumes it remains that engine's behavior.

### Read-only tools of your own MCP servers

A server you added under **Plugins → MCP servers** describes its tools in its
`tools/list`, including the standard MCP annotations. When a tool is annotated
`readOnlyHint: true` and not `destructiveHint: true`, a call to it skips the
approval card in every level and leaves a chip instead ("approved … (read-only)"),
recorded in the decision log with the source `read-only-tool`. Everything else
still asks: writes, destructive tools, tools with no annotations, tools whose
hints Atomic has not seen yet, built-in and project `.mcp.json` servers, questions,
sandbox changes and host-computer control. `idempotentHint` never skips a card:
an idempotent write is still a write.

Each server has a **Skip approval for read-only tools** switch on its row in
Plugins → MCP servers. It is on by default and stored as
`"autoAllowReadOnly": false` in that server's `config.json` entry when you turn
it off. This is the one exception to "arbitrary `readOnlyHint` claims are not
authorization": it applies only to servers you configured yourself and can be
switched off per server. A server can mislabel its own tools, so turn the
switch off for any server you do not trust that far.

Where the annotations come from depends on the engine:

- **pi** and **API-model** bots list the tools themselves, so each ask carries
  the tool's own annotations.
- **Codex** asks name the server; its approval metadata carries the annotations
  when Codex includes them.
- **Claude** and **ACP** engines run the server inside the CLI, so Atomic uses
  what it last saw from that exact server (same command and arguments, or the
  same URL): the result of **Test**, or a background probe at the start of a
  turn when the saved hints are missing or over an hour old. Hints older than a
  week are not used. Until hints are known, the call asks. ACP asks are matched
  to a server by the agent's title (`mochii__list_tasks`, `list_tasks (mochii
  MCP Server)` and similar); an agent that names tools some other way keeps
  asking.

The level set follows the provider-boundary approach in
[T3 Code's permission modes](https://github.com/pingdotgg/t3code/blob/e16b8b059c9f5ff6dfed1addecffb831c6aee043/docs/user/permission-modes.md):
Supervised, Auto-accept edits, Auto, and Full access, each a provider mode
rather than an app rule, with a remembered approval that belongs to the
provider's session. Its quieter default is Full access; OpenMausBot keeps its
own opt-in desktop confirmation and Ask as the default.

### Adobe edits always ask

Illustrator (Beta)'s local MCP server (`http://localhost:18412/v1/mcp`, or any server named `adobe-illustrator`) is never handed to an engine directly. Atomic mounts its own loopback proxy in its place (`server/adobe-edit-proxy.ts`), and the engine authenticates to that proxy with a turn capability. The Adobe key stays in Atomic.

- A tool runs without a card only when Illustrator marks it `readOnlyHint`, does not mark it destructive, and its name has no write verb (`server/adobe-edit-gate.ts`). Every other tool, an unannotated one included, is a write.
- A write shows the **Adobe edit** card first: the planned change and a before preview, **Allow** or **Deny**. Deny, an expired card or a cancelled turn forwards nothing.
- After Allow the edit runs, an after preview is taken, and a second card offers **Keep** or **Revert**.
- When the call names a design file, Illustrator opens a copy under `<data dir>/Atomic Edits/<task>/` and the original is never changed. Revert discards the copy.
- No approval level answers these cards. Full access, GOD MODE, a Chief's delegated grant and the bot's always-allow list are not consulted, and the card has no Always allow.
- Preview images over 1024 px or 300 KB are shrunk (macOS `sips`) or replaced by a one-line note before they reach the model.

## Verification for contributors

The [Full Access workflow recipe](verification/full-access.md) tests immediate
profile, routine, team, skill, and peer actions through the real server and MCP
proxy. Its fixture also verifies that explicit Ask sibling threads still wait.

Run `pnpm exec electron scripts/smoke-approval-modes.cjs` to exercise the real
private desktop-to-server grant protocol in a disposable fixture. It verifies
HTTP elevation rejection, Full → Auto → Ask on resumed Claude turns, and
Antigravity automatic tool approvals on new and resumed Full access turns across
multiple model variants. It also checks that Ask and legacy Auto still prompt,
peer-started Full turns auto-approve, switching the receiving bot back to Ask
restores prompts even for a Full-access sender, delegated Codex Custom uses the
native Auto reviewer consistently, and questions remain interactive. Provider
processes are scripted fakes; this does not verify live account eligibility or
the quality of a provider's automatic reviewer. No live user data is used.
Grok coverage exercises two model selections across fresh/resumed Auto turns,
real built-in MCP reads under a scripted native reviewer, returning to Ask,
and held deletion, credential, spoofed-title command, and question requests.

## iPhone and iPad model and mode picker

Mode availability reloads when the paired connection becomes live, when the app returns to the foreground, and when the chat is reopened. If loading fails, the popup shows one short line with one action (for example "Pair this iPhone again to change modes."); there is no retry button, because a retry never changed the answer. Cancelled and superseded requests cannot overwrite a newer response.

Who can change modes: a phone paired as an Administrator. That is either the phone the desktop app paired (its sidecar relays each request as a named companion device with the private relay capability; `pairedModeAuthority` in `server/bot-work-modes.ts`) or a phone with a server session holding the admin scope. Before 2026-11-15 only the second counted, so every phone paired through the desktop app, Erick's Administrator iPhone included, was told mode controls were locked. The sidecar never forwards the phone's bearer, so the server could not see a session. No other local caller counts: a bot's shell has no relay capability.

On a paired desktop connection, open the model popup and select the bot’s mode:
Plan, Ask, Auto edits or God Mode. The popup and model chip show the server’s
active state. A pending confirmation does not turn God Mode on. The selection
applies to all of that bot’s threads; other bots keep their own settings.
Modes remain selected until changed or their pairing is revoked or expires;
Stop interrupts work but does not change the selected mode. Settings initially
allows all four choices without activating them. Auto and Custom remain
separate desktop approval levels, outside this four-choice availability list.

Settings > Available modes controls the choices. Disabling a mode stops
associated work and returns affected bots to Ask, except Plan: removing Plan
from available choices never releases an existing plan. Ask is always available.
Choosing Ask stops this bot’s work before returning. God Mode and Auto edits
require a server-issued confirmation on the same paired Administrator device.
Revoking that pairing returns elevated selections to Ask; Plan remains restricted. For a desktop-paired phone, Disconnect in the desktop app's Settings sends the server `openmausbot:companion-device-revoked`. Revoking from the sidecar's own control page doesn't send it yet. A confirmation
expires after two minutes and cannot be replayed or used for another bot.

Plan is enforced for Claude (`claudeAgent`), Codex, and the shared chat runtimes:
Grok API (`grok`), OpenAI-compatible, MiniMax, Mistral and Ollama Cloud.
Claude uses Atomic's PreToolUse policy and permission broker: Read, Glob and
Grep are allowed; edits, shell commands and all connected tools are refused.
Its built-in tool list is restricted and user/project hooks and plugins are
excluded. Codex retains its native read-only sandbox as the filesystem boundary,
while Atomic rejects escalation requests and removes connected tools.
The chat runtimes gate calls before execution; only Atomic's own cloud screenshot
and screen-size reads are allowed. Custom MCP read-only annotations are not
trusted; those tools are denied until a curated policy exists.

Pi, Atomic Engine/custom ACP, and the ACP-family CLIs (including Grok CLI)
do not offer Plan and cannot start a Plan turn. All other driver kinds are
unavailable unless explicitly listed above. A shared callback cannot control
a tool an external process runs without asking. Follow-up:
https://mochii.example.invalid/projects/080965c2-afad-47d4-8c56-97a390b7fd18?taskId=0dec787b-7166-43e6-b697-13ea8bec7a9d

Review the plan in the conversation, then use **Approve plan and continue in Ask**
in the iOS model menu. Desktop confirms before leaving Plan. Approval is bound
to the bot's current model/thread revision and latest message identifiers.
Changing Settings, revoking a pairing or switching models never silently releases
Plan. Auto edits remains available only on engines with an edits-only mode.
Phone-only chat does not control a paired computer or offer these permissions.

A paired bearer identifies the authorized device; it is not cryptographic proof
that Face ID ran. Full access still does not bypass service access or operating
system protections. No token storage or pairing format changes are involved.

## Task execution default

A direct request to perform a task authorizes its routine implementation and
verification without a separate “start” or “continue” confirmation. This applies
to ordinary chats and goals. Shared instructions are sent to every engine; direct
and room turns also rebuild bounded user scope from the active conversation
branch independently of assistant/tool output. Later limits and revocations win.
Truncated scope requires history lookup, not invented permission.

An existing applicable approval satisfies its action's gate. Explicit Ask/Plan
settings, native provider controls, organization restrictions and mandatory
platform gates remain in force. Auto is already the default for owner-created
bots except local computer consent; providers without a reviewer may still ask.
This policy does not convert a natural-language request into Full Access.

Verification: the ordinary-task case in `server/personal-goals.e2e.test.ts`
checks real-server prompt delivery with an isolated fake engine and no goal.
It does not prove live models will never ask an unnecessary question.

## Delivering ready pull requests

Always merge all PRs when ready within the repository and task scope the person
has authorized. Bots finish drafts, resolve ordinary failures, verify current
checks and the target branch, and merge without requesting approval already
given. Release locks, branch protection and required approvals still apply.
Review-only requests, explicit no-merge limits and later restrictions take
precedence. Bots report blocked or superseded PRs and verify merge results and
required branch synchronization. This is a shared agent instruction, not a
background auto-merge service.
