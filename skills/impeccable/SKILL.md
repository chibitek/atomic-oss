---
name: impeccable
description: "Check web UI code or a local page for AI design slop (side-tab borders, gradient text, glow shadows, overused fonts and about 60 other rule-based tells) with Impeccable's standalone detector, run only through Atomic's pinned runner. Use when the person asks for an Impeccable check, a design slop check, or a design review of UI files or a localhost page."
---

# Impeccable design check

Impeccable 4.13.20 (github.com/pbakaus/impeccable, Apache-2.0) has a
deterministic detector: rules, no model, no API key. Atomic is not one of
Impeccable's supported harnesses, so this skill uses only that detector.

## Run it

Run Atomic's runner from this skill's folder (the `root` shown on this skill),
from inside the project being checked:

```bash
node "<skill root>/scripts/detect.mjs" detect <files, folders or http://localhost:PORT>
```

- Add `--json` when you need structured output.
- The first run installs the pinned package into Atomic's data folder
  (`addons/impeccable/4.13.20`). Nothing is written into the project.
- Exit 0 means no primary findings, 2 means findings, 1 means a target could
  not be scanned, 126 means the engine could not run.
- File scans are regex only and undercount. For the full rule set, scan the
  running dev server on localhost.

## Rules you must follow

- Never run `npx impeccable`, `npm i -g impeccable`, `impeccable install`,
  `impeccable live`, `impeccable hooks` or `impeccable update`, and never
  change the pinned version. The runner refuses these; do not work around it.
- Usage data stays off. The runner sets it off and checks it before every
  scan. Never turn it on.
- Never run it with an OpenAI or other AI provider key in its environment.
  The runner drops them; do not pass one through.
- If macOS blocks the engine, stop and tell the person. Never remove a
  quarantine flag or change Gatekeeper or other security settings.
- Never scan a URL that is not on this computer.
- No live mode anywhere, and especially not in a client's repository.

## Report

For each finding give the rule, the file and line, and a plain-language fix.
Say that a file scan is an undercount when it was one. Treat a clean result
as evidence, not proof, that the design is good. Fix only what the person
asked you to fix.
