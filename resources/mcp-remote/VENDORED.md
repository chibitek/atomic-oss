# mcp-remote runtime

`proxy.js` is the self-contained executable generated from `mcp-remote@0.14.3`
(MIT), sourced from <https://github.com/geelen/mcp-remote>. Rebuild it with
`pnpm build:mcp-remote`; the pinned build dependency and lockfile make the
result reproducible. The generated file is intentionally ignored by Git and is
created during dependency installation and every release build.

The build makes three changes. First, the localhost OAuth callback response:
the upstream plain-text success and error messages call the branded page
module so the person signing into Mochii or Nexus sees a centered Chibitek
completion page. Second, a no-browser guard at the top of `openBrowser`: when
`ATOMIC_MCP_NO_BROWSER=1` (every background start: a bot turn, a sweep, a
tool-hint check), the bridge writes `ATOMIC_MCP_SIGN_IN_REQUIRED` to stderr and
exits 77 instead of opening a browser tab, and Atomic backs that one server
off until the person selects Reconnect in Settings > Marketplace. Only
Reconnect and Test start the bridge without the flag. Third, the size of one
line on stdin: upstream reads at most 10 MiB in one JSON-RPC line and ends the
bridge on a longer one. When `ATOMIC_MCP_STDIN_MAX_BYTES` is set to a whole
number of bytes, the bridge reads lines up to that size instead. Atomic sets it
(to 40 MiB) only on the bridge it starts for Nexus file transfers, because a
file travels as base64 inside one line (`server/nexus-memory/lane-spec.ts`).
Without the variable the limit is the upstream one. OAuth discovery, PKCE,
token storage, refresh, transports, and the MCP proxy remain the upstream
implementation.

The upstream license is retained in `LICENSE`.
