# Atomic extension for VS Code

`vscode/` in this repository is an editor extension that lets people work with
their Atomic team without leaving the editor. It runs in VS Code and in the
VS Code forks Atomic already connects to: Cursor, Windsurf and Antigravity. It
is private: it is installed from a `.vsix` and never published to a
marketplace.

## What it does

- **Team sidebar.** An "Atomic" view in the activity bar lists Chibi first,
  then every bot, each with its status (working, waiting on you, idle) and its
  recent threads. It refreshes every 30 seconds while visible.
- **Chat.** Opening a bot or thread shows the conversation in an editor
  panel. Messages are sent with `send_to_thread` (or `start_thread` for a new
  thread), and replies appear by polling `wait_thread` and `read_thread`.
  While a bot works, Stop (or Esc) calls `stop_thread` for that thread only,
  and messages typed meanwhile wait in the editor and go in order once the
  turn settles. Images (paste, drop, or + > Add image) go with `images` on
  `start_thread`/`send_to_thread`; transcript images come from `read_thread`'s
  per-message image list and are fetched once each with `read_image`.
- **Send code.** *Atomic: Send Selection to Bot…* and *Atomic: Send File to
  Bot…* (editor and explorer context menus, Command Palette) start a thread
  whose first message carries the workspace-relative path, line range,
  language and the code in a fenced block, capped at 40 KB with a truncation
  note.
- **Workspace context.** Threads started from the editor include the
  workspace folder, git remote (with any credentials removed) and branch as
  plain text, so bots can use linked repositories. No server tools were added
  for this.
- **Ask Chibi.** *Atomic: Ask Chibi…* sends a question to the bot named by
  the `atomic.defaultBot` setting (default `Chibi`, which also finds the
  team's Chief of Staff).

## How it authenticates

It reuses the per-editor connected-assistant token that **Settings > Connected
assistants > Code editors** issues (`server/editor-connect.ts`). Connecting an
editor writes an `atomic` MCP server entry into that editor's config:

| Editor | Config file | Key |
| --- | --- | --- |
| VS Code | `~/Library/Application Support/Code/User/mcp.json` (macOS) | `servers.atomic` |
| Cursor | `~/.cursor/mcp.json` | `mcpServers.atomic` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` | `mcpServers.atomic` |
| Antigravity | `~/.gemini/antigravity/mcp_config.json` | `mcpServers.atomic` |

The extension picks the file from `vscode.env.appName`, reads that entry, and
starts the same stdio MCP server (`command`, `args`, `env`, including
`ATOMIC_ASSISTANT_TOKEN_FILE` and `OMB_PORT`). It then speaks newline-delimited
JSON-RPC to it, exactly as the editor's own AI chat does and as
`server/connected-assistants-mcp.e2e.test.ts` proves. It never reads the token
itself, never uses the desktop's private mutation token, and never calls
Atomic's HTTP routes directly. Scope and auditing are therefore the same as
for the editor's built-in assistant: messages appear in Atomic attributed to
that editor, and only the assistant tools are reachable.

If the entry or its token file is missing, the sidebar says "Connect this
editor in Atomic: Settings > Connected assistants > Code editors" with an Open
Atomic button. When the MCP process exits, the extension starts it again
with backoff, and it re-reads the config file when Atomic rewrites it.
Disconnecting the editor in Atomic removes the token file, and the extension
stops working immediately.

## What it cannot do

- **Approve tool calls.** Assistants cannot approve bots' tool calls, answer
  their questions, sign in to connectors or enter secrets. When
  `wait_thread` reports `needs-person`, the chat shows "Waiting for your
  approval in Atomic" with an Open Atomic button. Approvals stay in Atomic.
- **Create bots or rooms,** unless the person turns that switch on for the
  editor in Atomic (the extension does not offer it either way).
- **Work without the Atomic app.** The desktop app must be running on the
  same computer; the MCP server only talks to `127.0.0.1`.

## Build and install

```sh
pnpm --filter atomic-vscode test
pnpm --filter atomic-vscode package   # writes vscode/atomic-0.1.0.vsix
code --install-extension vscode/atomic-0.1.0.vsix
```

Use `cursor`, `windsurf` or `antigravity` instead of `code` for those editors,
or use **Extensions > ... > Install from VSIX...** in the editor.
