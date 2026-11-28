# Addigy's hosted MCP server

Addigy runs an official MCP server at `https://mcp.addigy.com/mcp`. It uses
MCP Streamable HTTP, takes an Addigy API key in an `x-api-key` header, and has
about 240 tools. Addigy's own setup guide:
<https://support.addigy.com/hc/en-us/articles/53908762546195>.

Chibitek uses it for Addigy. `chibitek/apple-fleet-mcp` stays for Datto RMM
only (run it with `ADDIGY_DISABLED=1`, or without an Addigy key).

## Add it to Atomic

Settings > Marketplace > MCP servers > Add, then:

| Field | Value |
| --- | --- |
| Name | `addigy` |
| Type | URL (Streamable HTTP) |
| URL | `https://mcp.addigy.com/mcp` |
| Headers | `x-api-key: <your Addigy API key>` |

Paste the key itself into the header. On the desktop app Atomic moves it into
its encrypted credentials store (`credentials.bin`, Keychain on macOS, DPAPI
on Windows) as you save, and `config.json` keeps only
`[stored securely by Atomic]`. The key never appears in Settings again, in
chat, or in a log. The same entry in `config.json` looks like this before the
key is moved:

```json
{
  "mcpServers": {
    "addigy": {
      "type": "http",
      "url": "https://mcp.addigy.com/mcp",
      "headers": { "x-api-key": "YOUR_ADDIGY_API_KEY" }
    }
  }
}
```

A `${ADDIGY_API_KEY}` reference in a URL server's header is **not** filled in
by Atomic. Atomic's secure store keeps each value under the server that uses
it, not under a variable name, so there is nothing for the reference to point
at. Paste the value instead.

Use a key scoped to what the bot should do (Account > Integrations in
Addigy). The server can never do more than the key allows.

## Confirming changes (elicitation)

Addigy refuses every tool that changes or deletes data unless the client can
answer an MCP elicitation, the server's "Delete policy X?" question. Atomic
puts that question on a permission card that names the server:

> addigy asks: Delete policy X? This cannot be undone.

- **Allow** answers `accept`, **Deny** answers `decline`.
- The card always waits for you. No approval mode (Full Access included),
  "always allow" or reviewer answers it.
- A question nobody answers within 15 minutes, or one still open when the
  session ends, goes back as `cancel`: no answer, not a no.
- Atomic only answers plain confirmations: a question with no fields, or one
  yes/no field. A form that asks you to type something, or a link to open, is
  answered `cancel` and never filled in for you.

This works for Claude bots (Claude Code forwards the question over
stream-json) and Codex bots (Codex's app-server forwards it). The chat-model
engines and Pi only start command (stdio) servers, so a URL server does not
reach them at all.

Start with read-only calls: `WhoAmI` returns the key's name and your
organization id, then try a list such as `GetPolicies`.

## Fallback: the mcp-remote bridge

For an engine that cannot reach a URL server, run Addigy through the
`mcp-remote` stdio bridge instead:

```json
{
  "mcpServers": {
    "addigy": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://mcp.addigy.com/mcp", "--header", "x-api-key:${ADDIGY_API_KEY}"],
      "env": { "ADDIGY_API_KEY": "YOUR_ADDIGY_API_KEY" }
    }
  }
}
```

- Write the header with no space after the colon. `mcp-remote` mis-parses a
  `--header` value that contains a space, and it fills in `${ADDIGY_API_KEY}`
  from its own environment.
- Atomic seals the `ADDIGY_API_KEY` value in its secure store like any other
  server secret, and runs its bundled, pinned copy of `mcp-remote`.
- **Writes may not work through the bridge.** `mcp-remote` may not pass
  elicitation through, and without it Addigy denies every change. Reads are
  unaffected. Prefer the URL entry above.
