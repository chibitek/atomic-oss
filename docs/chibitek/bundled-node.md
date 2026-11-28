# Bundled Node.js and npm

Atomic installs Claude Code, Codex and OpenCode with one click, including on
a Mac that has never had Node.js. Nobody opens Terminal.

## What ships

| Piece | Where it comes from | Size |
|---|---|---|
| Node.js | Nothing new. Electron's own Node (Electron 43 = Node 24.18), the same runtime the Atomic server already runs on through `ELECTRON_RUN_AS_NODE`. | 0 MB |
| npm | npm 12.2.0, downloaded from `https://registry.npmjs.org/npm/-/npm-12.2.0.tgz` by `scripts/prepare-npm.mjs` and checked against the registry's SHA-512 integrity. The tarball itself ships, as `Resources/npm/npm-12.2.0.tgz`; the server extracts it on first use (below). | about 3 MB |

Why the archive and not the unpacked folder: electron-builder drops nested `node_modules` folders from `extraResources`, filter or not, so the unpacked npm shipped without its own dependencies in Mac 0.1.121 and Windows 0.1.122, and "Connect Claude" failed with npm unable to load `lib/cli/entry.js`'s dependencies. One file cannot lose half of itself. `scripts/after-pack.mjs` fails a package whose `Resources/npm` is anything but the pinned archive, or whose archive lacks `node_modules/@npmcli/config`.

`pnpm build:npm` stages it, and `pnpm package:prepare` runs that step.

## Why this option

Two options were weighed:

1. **Electron's Node plus a pinned npm (chosen).** Nothing new to sign or
   notarize, nothing to keep patched beyond the Electron upgrades the app
   already does, and almost no size cost. The server already runs on this
   runtime, and the MCP proxies already start child processes with
   `process.execPath` and `ELECTRON_RUN_AS_NODE=1`, so the pattern is proven
   in production.
2. **A pinned official Node.js build in Resources.** About 45 MB to 110 MB
   more per architecture, another binary to sign and notarize, and its own
   security updates. The only advantage would be a Node version that differs
   from Electron's, which no engine needs today.

npm 12 requires Node `^22.22.2 || ^24.15.0 || >=26.0.0`. When Electron is
upgraded, check its Node version against that range
(`scripts/prepare-npm.test.mjs` covers the range function).

## How it runs

`server/node-runtime.ts`:

- `npmLaunch()` picks the bundled npm: `server/bundled-npm.ts` checks
  `$OMB_RESOURCES_PATH/npm/npm-12.2.0.tgz` against the pinned SHA-512,
  extracts it with node-tar (bundled into the server, so no external `tar`,
  same on Windows and macOS) into `<data>/tools/npm-runtime/12.2.0`, checks
  the version and that npm's own `node_modules` are there, and reuses that
  folder from then on (the server warms it a few seconds after boot). It is
  run by `process.execPath` with `ELECTRON_RUN_AS_NODE=1`. Then npm on
  PATH (a developer checkout, a server image), and otherwise reports none.
- `ensureNodeShim()` runs at server boot on Electron. It writes
  `<data>/tools/node/bin/node`, a small script that runs the Atomic executable
  as Node. Engines installed with npm start with `#!/usr/bin/env node`, so
  they need a `node` on PATH. The shim directory is added at the **end** of
  the engines' PATH, so a Node.js the person installed themselves always
  wins. The shim loads `clear-run-as-node.cjs` first, which removes
  `ELECTRON_RUN_AS_NODE` from the environment, so a program an engine starts
  (another Electron app, an editor) still starts normally.
- The shim is rewritten when the app moves (a new version), because its text
  includes the executable's path.

`server/engine-install.ts` installs into `<data>/tools/npm` exactly as
before, with the same fixed argument list. Only the way npm is started
changed. Reticle's pinned install uses the same `runNpm`, so it also works on
a Mac without Node.

## Verified

On macOS arm64 with `PATH=/usr/bin:/bin` plus the shim (no Node.js anywhere),
Electron 43 ran the bundled npm 12.2.0 and installed and started:

- `@anthropic-ai/claude-code` 2.1.287, including its install script
- `@openai/codex` 0.160.0
- `opencode-ai` 1.18.34

A process started through the shim saw `ELECTRON_RUN_AS_NODE` cleared.
