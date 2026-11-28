# Attribution

`SKILL.md` is adapted from the `core` usage guide that agent-browser serves with
`agent-browser skills get core`: `skill-data/core/SKILL.md` and
`skill-data/core/references/trust-boundaries.md` in
<https://github.com/vercel-labs/agent-browser> at tag `v0.38.1` (the engine
version Atomic bundles; see `server/browser-engine-release.ts`). SHA-256 of the
source files at that tag:

- `skill-data/core/SKILL.md`: `9c02e42ab9bb80b78a28c7f2eba422b6f4f7aa34b37c5fba9473208ab1ec718b`
- `skill-data/core/references/trust-boundaries.md`: `011b72f87af0002beb8475b9c50baf70067737e89ca9f09ff6ce2b03a456b33c`

agent-browser is Copyright 2025 Vercel Inc. and licensed under the Apache
License, Version 2.0. The license text is included unchanged as
`LICENSE-agent-browser.txt`. The upstream tag has no NOTICE file.

## Changes made by Chibitek

Chibitek modified the guide for Atomic on 2026-09-26:

- Rewritten for Atomic's MCP browser tools (`agent_browser_*`, core profile)
  instead of the `agent-browser` shell command.
- Removed: global `npm install` and `agent-browser install`, the stub's
  instruction to prefer agent-browser over the host's browser tools, shell
  session exports, daemon/dashboard/doctor/plugin/provider/cloud material,
  network mocking and HAR capture, React/profiling/recording sections, and
  pointers to other upstream skills.
- Removed the examples that type a password or card number, the credential
  vault and cookie-import flows, the CAPTCHA-solving plugin and stealth launch
  mutators. Replaced them with Atomic's sign-in rules: credentials only for a
  sign-in the person authorized, and one-time codes, CAPTCHAs, payment and ID
  details, and unapproved consequential actions go to the person.
- Kept and condensed: the snapshot and ref loop, waiting guidance, form,
  screenshot and tab advice, result-size advice (including the 0.38 `delta` and
  `ifChanged` options) and the untrusted-content rules.

Why it is static: the standalone release binaries Atomic bundles do not carry
upstream's `skill-data`, so `agent-browser skills get core` has nothing to
serve inside Atomic, and the core MCP tool profile has no skills tool. Update
this skill whenever the bundled engine version changes; a test fails if the
manifest version and the engine pin disagree.
