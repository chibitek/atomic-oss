# Bring your own MCP servers

A Marketplace listing is not required for an official vendor connector. Ask your bot
to add it: the bot verifies the address against the vendor’s documentation, then
uses the available authorized settings tools or computer controls. Optional token
and header fields stay blank; complete browser sign-in if requested. Organization
restrictions, bot access and approvals still apply. The bot tests the connection
before reporting it ready.

Open **Settings → Marketplace → MCP servers → Add server** to give your bots tools from an
MCP server you trust. A server is one of two things:

- **Run a command** — a local stdio server. Add the executable, put each
  argument on its own line, and add any environment variables as `KEY=value`.
- **Connect to a URL** is the default. Enter a name and the vendor's official
  MCP URL, save, then choose **Test** to finish browser sign-in if requested.
  No command or API key is needed for servers that support browser sign-in.
  **Advanced** keeps direct HTTP/SSE and optional headers available for servers
  that document those settings. Command-based connections remain available.

OpenMausBot saves a new server switched off. Use **Test** to start the command
(or connect to the address), complete the MCP handshake, and see the tools it
advertises. Then turn it on. It becomes available to compatible bots on their
next task; no app restart is needed.

For browser sign-in connections, **Test** and **Reconnect** wait up to five
minutes, including time for multifactor authentication. Concurrent clicks for
the same resolved connection share one sign-in attempt. Closing one waiting
request does not cancel another person's still-open request. Bot sessions
remain separate and never open sign-in pages in the background.

The bundled bridge keeps its callback hostname and port stable. If an unrelated
program occupies the callback port, the connection fails instead of silently
changing its registered address. Explicitly configured hostnames are preserved.
An existing Windows connection using the old implicit numeric hostname may
need one sign-in after updating; saved credential files are not migrated.


Tokens for direct URL servers go in headers, never in the address. Complete
browser sign-in through **Test** or **Reconnect** before using a connection
from a bot; background bot tasks do not open sign-in pages.

### Import and choose tools per bot

**Paste config** accepts an `mcpServers` JSON block, a server-name map, or a
single named entry — commands and URL servers alike, in the shape Claude Code,
Cursor and Claude Desktop write. Import is all-or-nothing, refuses existing
names, and adds servers switched off—even if the pasted config says enabled.
It does not install, execute or connect to them. Test explicitly, then enable
the servers you trust.

**Import from your other AI tools** (beside the Claude Code switch) looks for
MCP servers already defined on this computer when you select **Find servers**.
It reads, and never changes, these files:

| Tool | File |
| --- | --- |
| Claude Code | `~/.claude.json` (`mcpServers`, and each project's `mcpServers`) |
| Claude Desktop | `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS; `%APPDATA%\Claude` on Windows, `~/.config/Claude` on Linux) |
| Codex | `~/.codex/config.toml` (`[mcp_servers.*]`; `$CODEX_HOME` when set) |
| Cursor | `~/.cursor/mcp.json` |
| Qwen Code | `~/.qwen/settings.json` |
| Gemini CLI | `~/.gemini/settings.json` |
| Antigravity | `~/.gemini/antigravity/mcp_config.json` |
| OpenCode | `~/.config/opencode/opencode.json` (`mcp`) |
| Hermes | `~/.hermes/config.yaml` (`mcp_servers`) |
| Atomic Engine | `~/.atomic/config.yaml` (`mcp_servers`) |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` |
| VS Code | `~/Library/Application Support/Code/User/mcp.json` (the user-level `servers`) |

A missing file is skipped and a malformed one is reported by name. The same
server found in several tools appears once, with a badge for each tool: two
definitions are the same server when they reach the same URL (including a URL
run through `npx mcp-remote`, at any version) or run the same command with the
same arguments. A server Atomic already has is marked **Already added**.

The list shows names, the transport, the address or command line with anything
that looks like a credential masked, and the **names** of environment variables
and headers; their values never leave the Atomic server. Select servers and
**Import selected**: the server reads the files again and copies the chosen
definitions, values included, exactly like a server added by hand (secrets
into the secure store, see below), switched off until you test and enable it. Nothing is imported, started
or connected on its own. Values another tool resolves at run time are not
copied and are noted instead: Codex `env_vars`, `env_http_headers` and
`bearer_token_env_var`, and placeholders such as `${input:token}`.

Open a bot’s **Tools → Access → MCP servers** to narrow the enabled global
servers offered to it. Existing bots keep all enabled global servers until you
choose a subset; switching them all off means none. **Use every enabled server**
restores the default, including future additions. Stop all of that bot’s running
turns before changing this selection; the next direct or channel turn gets the
new list. The list does not filter project-local `.mcp.json` files and is not a
shell sandbox. Individual tool approvals depend on the engine and approval mode.

### Which engines reach which servers

| Server | Claude Code bots | Codex bots | ACP bots (Cursor, Grok, Kimi, …) | pi bots | API-model bots |
| --- | --- | --- | --- | --- | --- |
| Command (stdio) | yes, through the result gate | yes | yes | yes | yes |
| URL, Streamable HTTP | yes | yes | when the agent advertises `http` | not yet | not yet |
| URL, SSE | yes | no (Codex has no SSE transport) | when the agent advertises `sse` | not yet | not yet |

A server an engine cannot reach is left out of that bot's turn with a note in
the server log; nothing else breaks. pi bots mount stdio servers through
Atomic's pi MCP extension, which asks before every call to one of your
servers. Box (cloud computer) bots run their turn on the remote computer and
get no custom servers from this machine. A URL server that needs a sign-in
reaches pi and API-model bots when it is added as a command through
`mcp-remote` (as the seeded Mochii and Nexus servers are).

## What a Claude bot sees, and the "Also use my Claude Code MCP servers" switch

A bot on the Claude engine gets the tools and instructions its owner gave it:
the servers above, its integrations (computer, browser, agents, phone), and
its own project's `<cwd>/.mcp.json`. By default it does **not** inherit this
machine's Claude Code setup — the MCP servers and claude.ai connectors in your
user or local Claude config, your skills and agents, your hooks, and your
personal `~/.claude/CLAUDE.md`. Those were being mounted into every turn of
every bot (one measured desktop added 407 tools, ~10k tokens per model call)
and were reachable by the bot. Codex bots get the same treatment: every
server declared in `~/.codex/config.toml` is switched off for the bot's
app-server (`-c mcp_servers.<name>.enabled=false`). Codex launches a fresh
app-server for every turn, so one measured desktop started 15 personal
servers (docker gateways, DAW and computer-use bridges) before every Codex
reply. To give Codex bots your own `config.toml` servers again, set
`{"features": {"codexUserMcp": true}}` in `~/.openmausbot/config.json`.
Only bare TOML names (letters, digits, `_`, `-`) can be switched off this
way; a server with any other name still starts.

If you want Claude bots to see your own Claude Code MCP servers too, switch on
**Also use my Claude Code MCP servers** at the top of Plugins → MCP servers.
With it on, every Claude bot also loads the servers and connectors from your
Claude Code config on every message; skills, hooks and the personal
`CLAUDE.md` still stay out. More tools means more tokens per message, so keep
it off unless you need those servers — the recommended way to give a bot a
server is still this page or the bot project's `.mcp.json`.

The switch drops the CLI flag `--strict-mcp-config` (Claude Code 1.0.60+)
while keeping `--setting-sources project` (1.0.125+). The environment variable
`OMB_CLAUDE_INHERIT_USER_CONFIG=1` on the OpenMausBot process remains the full
escape hatch back to the old launch: it restores everything, for every Claude
bot, until you remove it. The harness also picks the session's compaction
window with `--autocompact` (2.1.221+). OpenMausBot reads `claude --version`
whenever it lists engines (app load, the Engines page, after an update) and
only passes each flag to a CLI that accepts it, so an older CLI keeps working
— without the controls it predates — and the Engines page shows an update
notice with the exact command. `claude update` clears it.

## When your organisation manages MCP servers

If this computer is connected to an organisation (Settings → Organisation)
and its Admin turns off custom MCP servers, only servers whose name or address
is on the organisation's approved list reach bots. Other configured servers
stay in your list, marked **Managed by** your organisation, but bots do not
get them, and the "Also use my Claude Code MCP servers" switch has no effect.
**Paste config** is off, and **Add server** accepts only approved servers.
Nothing is written to `config.json`; disconnecting the organisation restores
the list as you configured it. With no organisation connection, none of this
applies.

Address entries are HTTPS only. The host is compared label by label, where
`*` stands for one or more whole labels (`https://*.example.com/mcp` matches
`https://a.example.com/mcp`, never `https://evil.test/x.example.com/mcp`),
and the path separately, where `*` matches anything.

Limits: a personal **Codex** engine switches off the MCP servers in your own
`~/.codex/config.toml` unless `features.codexUserMcp` is on, and an
organisation that restricts custom servers keeps them off either way. A
server whose name is not a bare TOML key still starts. Company Codex uses
its own separate home, without your `config.toml`.

## Advanced: edit the file

The same registry lives in `~/.openmausbot/config.json`:

```json
{
  "mcpServers": {
    "notes": {
      "command": "npx",
      "args": ["-y", "@example/notes-mcp"],
      "env": { "NOTES_TOKEN": "…" }
    },
    "docs": {
      "type": "http",
      "url": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer …" }
    }
  },
  "features": { "claudeUserMcp": false }
}
```

`type` is `http` (Streamable HTTP, the default) or `sse`. If you edit the file
by hand, restart OpenMausBot. Every bot whose engine can mount custom MCP
servers gets the enabled tools on its next task.

## Rules that keep this safe

- **Permission cards by default.** Custom servers are never pre-approved:
  on Claude their tools route through the permission broker into Allow/Deny
  cards; on Codex they keep the on-request approval policy; ACP engines
  relay the agent's own permission asks; pi and API-model engines ask before
  every call. Built-ins stay pre-quieted — only *your* servers ask. The one
  exception is a tool your server itself marks read-only (`readOnlyHint`, not
  destructive): it runs without a card while that server's **Skip approval
  for read-only tools** switch is on (the default). See
  [Approval levels](approval-levels.md#read-only-tools-of-your-own-mcp-servers).
- **Reserved names are refused** (`computer`, `agents`,
  `browser`, `phone`, `dweb`, `ogb`, …) so a custom entry can never shadow
  a built-in tool surface. Names are lowercase letters/digits/`_`/`-`, max
  32 chars, starting with a letter.
- **One bad entry never takes the fleet down.** Invalid entries are skipped
  with a logged reason; the rest still mount.
- **Credentials are write-only in the UI.** The API returns environment and
  header names, never their values. Leaving an existing value blank keeps it
  saved; removing its line deletes it.
- **Credentials stay off argv.** `env` values travel in the child
  environment (Codex argv carries env *names* only; Claude uses the private
  0600 mcp-config file; ACP passes them in the session payload with the
  wire log redacted). Header values do the same: Codex reads them from
  harness-named environment variables (`env_http_headers`), Claude from the
  0600 file.
- **Secrets live in the OS secure store on the desktop.** On macOS
  (Keychain) and Windows (DPAPI) the desktop app keeps every secret env or
  header value in its encrypted credential store, and `config.json` holds
  `[stored securely by Atomic]` in its place. The server gets the values once
  at launch and hands them to an MCP server only as environment variables (or,
  for a URL server, as headers). Settings lists which names are stored
  securely, never the values. A server whose stored secret is missing on this
  computer (a restored backup, say) stays off until you enter it again.
- **Tokens never sit on a command line.** Saving or importing a server
  converts the forms a server is known to read from its environment:
  `mcp-remote --header "Authorization: Bearer …"` becomes
  `--header Authorization:${AUTH_HEADER}` with `AUTH_HEADER` stored securely
  (mcp-remote expands `${VAR}` in a header), the Supabase server's
  `--access-token` becomes `SUPABASE_ACCESS_TOKEN`, and `docker run -e
  NAME=…` becomes `-e NAME`. Any other token-shaped argument is refused with a
  pointer to environment variables. On upgrade, the desktop app moves secrets
  already in `config.json` the same way, once; a command-line token it cannot
  convert is moved to the secure store, its argument becomes a numbered
  placeholder, and the server stays off until you name the environment
  variable it reads (Settings > Marketplace > MCP servers).
- **Without a secure store, nothing moves.** A development or headless
  server, or Linux without a keyring, keeps secrets in the 0600 config file as
  before, and Settings says so. Prefer tokens scoped to the one server.
- **Testing is bounded.** A command is stopped after the handshake (or eight
  seconds), its output is capped, and its stderr is never sent to the UI. It
  inherits none of OpenMausBot's workspace or provider credentials; only the
  environment variables configured for that MCP server are added. A URL test
  reads at most 1 MB and reports only the HTTP status of a refusal.
- **Addresses are checked.** A URL server needs a full `http://` or
  `https://` address with no credentials in it; header names must be valid
  HTTP field names and values a single line.
- **The result gate covers commands.** Oversized tool results from a stdio
  server are trimmed before they reach the model (`OMB_MCP_RESULT_BUDGET`).
  A URL server is contacted by the engine itself, so there is no process to
  stand between; its results arrive untrimmed.
- `"enabled": false` parks an entry without deleting it.

Addigy's hosted server, with its `x-api-key` header and write confirmations,
is set up in [addigy-mcp.md](addigy-mcp.md).
