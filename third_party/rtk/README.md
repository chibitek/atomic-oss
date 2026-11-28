# RTK source provenance

Atomic's RTK add-on (`shared/addons.ts`, id `rtk`) runs a program built from
this source. It is RTK ("Rust Token Killer") 0.50.0 by rtk-ai, Apache-2.0:

- Repository: <https://github.com/rtk-ai/rtk>
- Release tag: `v0.50.0`, commit `1d87b8e719ce0a50c223cd93ca64dd16921f9aec`
- Threat review: `~/repos/_security-reports/threat-report-rtk-2026-09-29.md`
  (verdict CONDITIONALLY SAFE; the conditions are met as described below)

`source/` is the tagged tree, unmodified, except that these were left out
because the build does not use them and they are instructions for coding
agents or RTK's own CI: `CLAUDE.md`, `.claude/`, `.github/` and `.rtk/`.
The hook scripts under `source/hooks/` stay because RTK compiles some of them
in for its `rtk init` command. Atomic never runs `rtk init` and never installs
those hooks; it writes its own (`server/hooks/rtk-hook.ts`).

`VENDORED.json` pins the version, commit and Rust toolchain.

## Build

`pnpm build:rtk` (part of `pnpm package:mac`) runs `scripts/build-rtk.mjs`:

- `cargo build --release --locked` against the committed `Cargo.lock`
  (every crate from crates.io with a checksum), with the toolchain version in
  `VENDORED.json` required.
- `RTK_TELEMETRY_URL` and `RTK_TELEMETRY_TOKEN` are removed from the build
  environment. RTK compiles its telemetry endpoint in from them, so this build
  has no endpoint at all and its only network code never runs.
- The finished binary is checked for embedded URLs. Every host it contains is
  listed and explained in `VENDORED.json` (`knownUrlHosts`): RTK's own
  documentation links and sample tool output in its built-in filter tests.
  The build fails on any other.
- Both Mac arches are built when their Rust target is installed. Homebrew's
  Rust has only the host's; without `rustup target add x86_64-apple-darwin`
  the Intel app ships without RTK and Settings says so.
- The staged binary is ad-hoc signed; electron-builder signs it with Atomic's
  Developer ID and it is notarized with the app.

## Running

The server runs RTK only through a launcher it writes to
`<data folder>/rtk/bin/rtk` (`server/rtk.ts`). The launcher sets
`RTK_TELEMETRY_DISABLED=1`, keeps RTK's history, recall and tee files under
`<data folder>/rtk/`, and unsets `RTK_TRUST_PROJECT_FILTERS`.

Approvals always see the command the model wrote. For Claude, a turn whose
permission mode checks nothing (Full access) rewrites in a PreToolUse hook;
every other mode approves the original command and runs the RTK form only
after the approval allowed it. Other engines are told to put RTK in front of
read-only commands only, and an approval card shows the command without it.
