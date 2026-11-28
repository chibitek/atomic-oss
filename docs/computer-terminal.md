# Computer panel: Terminal tab

A shell for the person at the desktop, next to the screen view in the Computer
panel. It runs inside the bot's Local VM or BYO VPS container, or, with an
opt-in, on this computer. Bots never see it: the routes refuse a bot's
token, a connected assistant and a service loopback.

## Switches (computer side)

Both switches live in Settings > Experimental. The Terminal tab starts on;
the shell on this computer starts off.

1. **Terminal tab**: shows the tab in the Computer panel. On unless turned
   off. Shells open inside
   the bot's Local VM container (user `cua`, home `/home/cua`) or its VPS
   container, through the same container runtime and SSH shim the bot uses.
   The container has to be running already: start the Local VM or VPS from the
   Computer tab first.
2. **Terminal on this computer**: lets the tab's "This computer" option open a
   shell on the machine running Atomic, as the signed-in desktop user, in the
   bot's working folder (the task workspace when the chat has one). Off unless
   the Terminal tab is on too. The server refuses `place: "local"` while this
   switch is off, whatever the client sends.

Both are workspace config (`features.terminal`, `features.localTerminal` in
config.json), so a managed install can preset them.

## How it works

- `server/terminal.ts`: one child process per session. A PTY comes from the
  OS `script` command (macOS: `script -q /dev/null`, fed through a FIFO
  because BSD script refuses a socket on stdin; Linux: `script -qfc`). Windows
  hosts run the shell over plain pipes: a line console without colours or
  cursor keys. The size is set once at open with `stty`; resizing the panel
  later does not resize the shell.
- `server/routes/terminal.ts`: `POST /api/bots/:id/terminal` with
  `{ place: "vm" | "cloud" | "local", threadId?, cols?, rows? }`, then
  `GET /api/terminal/:id/stream` (newline-delimited JSON, open until exit),
  `POST /api/terminal/:id/input` and `DELETE /api/terminal/:id`. The server
  picks the command for a place; the client never names one. A session is
  reachable only by the auth owner that opened it. At most 8 open at once.
  A shell nobody is streaming closes after ten minutes, and the stream
  writes a blank line every 25 seconds so a quiet shell does not look dead
  to an idle timeout (readers skip empty lines).
- `src/components/TerminalPanel.tsx`: xterm.js view, output over one fetch
  stream, keystrokes posted in order.

## From a paired phone

The iOS app's Computer screen has a Terminal button whenever the computer's
Terminal tab is on. It reaches the same four routes through the companion
sidecar, with two extra gates:

- **Per device, off by default.** Settings > Remote access has an "Allow
  terminal" switch on each paired device, separate from the cloud desktop
  switch, so an existing grant never widens on its own. Until it is on, the
  sidecar answers 403 before the request reaches the server. Turning it off
  disconnects the device, which cuts its open streams.
- **Each phone owns its shells.** The sidecar tags each request with the
  authenticated device id; the server keys the shell to `companion:<id>`, so
  one phone cannot attach to, type into or close another phone's shell or
  the desktop's.

"This computer" still needs the desktop's own Terminal on this computer
setting. The phone is a line console (colours and cursor moves dropped), so
full-screen programs belong on the desktop.

## From the terminal (`chibi terminal`)

`chibi terminal --bot ID [--place local|vm|cloud] [--thread ID]` opens the
same shell from a terminal on the computer running `chibi serve`. Keys go to
the shell as typed and Ctrl-] closes it. It uses the server's loopback owner,
so the desktop app's server refuses it (changes there must come from the app
or a paired device), and so does a service-trust server.

## Not covered yet

- Cloud Box (the hosted computer): no shell transport there; the place
  picker offers Local VM, VPS and this computer.
- Live resize and a WebSocket transport: add node-pty and a socket if the
  fixed size or typing latency becomes a problem.
