# Atomic for VS Code

Work with your Atomic AI team from the editor. Runs in VS Code, Cursor, Windsurf and Antigravity.

- **Team sidebar.** Chibi first, then every bot with its status (working, waiting on you, idle) and its recent threads.
- **Atomic in the chat bar.** An Atomic icon sits beside Codex and Claude Code in the secondary side bar. It opens on **Chats**: this workspace's editor conversations, newest first, with the bot, age and a dot while a bot is working or waiting on you. **View all** lists editor chats from every workspace. Editor chats are their own conversations: they never continue a bot's main chat in the app, but every one is saved in Atomic. The view reopens the last conversation. The header shows the chat's title, with a clock for Chats and **+** for a new chat; the back arrow also returns to Chats. The first time you open a chat, a note says it is synced with Atomic, so you can continue it in the app or on your phone.
- **Composer.** Enter sends, Shift+Enter adds a line. The bottom row has **+** (attach the current file, the selection or any files as removable chips; each is sent as a fenced block, capped at 40 KB), **/** for commands, the bot chip (who new chats go to), the mic and Send.
- **Stop and queue.** While a bot works, Send becomes a square Stop button, and Esc in the composer stops it too; the chat marks the turn Interrupted. Messages you type meanwhile wait above the box as Queued (remove any with ×) and go one at a time, in order, as the bot finishes. Stopping puts them back in the box. Stop needs Atomic 0.1.111 or later; older versions show "Update Atomic to stop from the editor".
- **Images.** Paste an image into the box, drop image files onto the chat, or use **+ > Add image…** (PNG, JPEG, GIF or WebP, up to 4 per message, 10 MB each, like Atomic's own composer). They show as thumbnails you can remove, and go with the message. Images in the conversation, yours and the bots', show as thumbnails; click one to see it larger. Needs Atomic 0.1.111 or later.
- **Slash commands.** Type `/` at the start of a message, or click **/**: `/new` starts a new chat, `/bot` switches bot, `/clear` starts fresh with the same bot, `/atomic` opens Atomic. Arrow keys and Enter pick one.
- **Dictation.** The mic button, or Cmd+D (Ctrl+D) while the chat is focused, starts and stops dictation. Speech is recognized on the Mac by Atomic's own speech helper (on-device where macOS supports it), and the text lands in the box for you to edit before sending. macOS asks once for microphone and speech recognition access. Needs the Atomic app on macOS.
- **Replies.** Markdown with headings, lists, tables, quotes, links and code blocks with a Copy button. A turn's internal summary (the digest Atomic keeps for bots) stays hidden, as in the app. While the bot works, a status line counts up ("Working… 12s"); afterwards its tool calls fold into one "Worked for 34s · 6 steps" line you can expand.
- **@atomic in VS Code chat.** Type `@atomic` in the Chat view to ask Chibi, `@atomic /bot Name ...` for a specific bot, or `@atomic /new` for a fresh thread. Stopping the response in the Chat view stops the bot too, and images you attach in the Chat view go along. Follow-ups continue the same Atomic thread, and files you attach with `#` go along. VS Code only: Cursor, Windsurf and Antigravity do not let extensions add chat participants.
- **Chat in a tab.** Open any bot or thread from the Team view in an editor tab, with the same chat.
- **Send code.** Right-click in an editor and choose *Atomic: Send Selection to Bot…* or *Atomic: Send File to Bot…*. The bot gets the file path, line range, language and the code (up to 40 KB).
- **Ask Chibi.** *Atomic: Ask Chibi…* from the Command Palette starts a new thread with your Chief of Staff.

Threads started from the editor include your workspace folder, git remote and branch so bots can use Atomic's linked repositories.

## Before you install: connect the editor in Atomic

The extension uses the same connection Atomic sets up for the editor's own AI chat. In the Atomic app, open **Settings > Connected assistants > Code editors** and click **Connect** next to your editor. Atomic gives that editor its own token (kept in a private file) and adds an `atomic` entry to the editor's MCP config. The extension reads that entry. There is nothing to paste.

To disconnect, click **Disconnect** in the same place. The extension stops working right away.

## Install

The extension is not on the Marketplace. Install the `.vsix` file:

```sh
code --install-extension atomic-0.3.1.vsix
```

Use `cursor`, `windsurf` or `antigravity` in place of `code` for those editors. Or, in the editor: **Extensions** view > **...** menu > **Install from VSIX...**, then pick the file.

## Commands

| Command | What it does |
| --- | --- |
| Atomic: Ask Chibi… | Ask your default bot a question in a new thread |
| Atomic: Open Chat with Bot… | Open a bot's current thread |
| Atomic: Send Selection to Bot… | Send the selected lines |
| Atomic: Send File to Bot… | Send the whole file |
| Atomic: Refresh | Reload the team |
| Atomic: Open Atomic | Bring the Atomic app forward |
| Atomic: New Chat | Start a new chat in the Atomic side bar view |
| Atomic: Chats | Show the side bar view's Chats list |
| Atomic: Dictate Message | Start or stop dictation (Cmd+D / Ctrl+D in the chat) |

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `atomic.defaultBot` | `Chibi` | The bot picked first when you send code or ask a question |

## What it cannot do

Approvals stay in Atomic. When a bot needs you to approve a tool call, answer a question, sign in or enter a secret, the chat shows **Waiting for your approval in Atomic** with an **Open Atomic** button. The editor cannot approve anything for you. Stop reaches only the chat you are in, never a room or another conversation.

## Build

From the repository root:

```sh
pnpm --filter atomic-vscode build     # dist/extension.js and dist/webview.js
pnpm --filter atomic-vscode test
pnpm --filter atomic-vscode package   # atomic-0.3.1.vsix
```
