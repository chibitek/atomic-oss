# Security Policy

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

- **Email** **soc@example.invalid**, Chibitek's security team, with the details.
- **Or, if it is enabled on this repository,** use GitHub's private vulnerability reporting on
  `chibitek/atomic` (**Security → Report a vulnerability**). The report stays visible only to you
  and the maintainers until a fix is published.

Atomic is maintained by Chibitek, Inc. It is a modified version of OpenMausBot; report problems in
Atomic to Chibitek, not to the OpenMausBot project.

You'll get a response as soon as possible, normally within a few days.

## Scope notes for researchers

- The harness server binds **127.0.0.1 only**. In packaged builds a loopback request
  needs a credential to read as well as to change anything: the desktop's private per-launch
  capability, a paired session, a connected assistant's token, or the phone relay's own capability;
  built-in agent integrations use narrower per-turn capabilities on `/api/internal/*`. A local
  process with none of these, which includes every bot's shell and MCP child, reaches only
  static files, `/.well-known`, pairing-code and email sign-in exchange, and the anonymous reads
  listed in `server/desktop-loopback-gate.ts` (liveness, brand, and the secret-free device and
  pairing-invitation lists the `chibi` command prints); reading a thread, search, an export or
  settings that way is a vulnerability. Self-hosted `chibi serve` with owner loopback trust is
  unchanged: there a local process is the owner. Anything that makes it reachable
  from off-machine without a paired session, lets one bot reuse another turn's capability, or lets
  a local *unprivileged other user* drive it is a vulnerability. On a hosted or shared workspace
  (service loopback trust, see `docs/self-hosting.md`) a session-less loopback caller — which
  includes every bot's shell — may use only the routes in `SERVICE_ALLOW`
  (`server/request-auth.ts`); reaching an admin route or approving a card that way is a
  vulnerability. Known and documented, not yet closed: that caller keeps the Slack worker's
  guarded routes, so a bot's shell can post into an existing Full-access thread, or open one while
  shared Full access is on, and get Full-access work done without a card. A worker-only relay token
  is the planned fix.
- In the desktop app, API keys, provider account keys, connected accounts and MCP server secrets
  live in the OS credential store (`credentials.bin`, sealed by macOS Keychain, Windows DPAPI or a
  Linux keyring). On Linux with no keyring (Electron's `basic_text` backend) Atomic refuses to
  save new ones rather than write them to a plain file (`electron/secure-store-kind.mjs`). A
  development or headless server keeps them in `~/.atomic-app/config.json`. Keys are
  write-only through the API (`configured` booleans out, never values). Any path that echoes a stored secret back — API response, SSE event,
  log line, argv visible in `ps` — is a vulnerability.
- Agents run real CLIs (`claude`, `codex`) with the user's own privileges, and the permission broker
  is the consent layer for risky actions. Bypasses of the broker (approving without a user decision,
  spoofing the broker socket) are vulnerabilities unless that bot is explicitly set to **Full
  access**. Full access is a standing user decision to approve provider permission requests; it must
  never answer questions or silently broaden product-level confirmations such as credentials,
  routines, skills, or peer communication.
- Spawning must never route user-influenced strings through a shell. Report any `shell: true` /
  `cmd.exe` string-building you find.
