# Vendored skill: Diagram Design

- Upstream: https://github.com/cathrynlavery/diagram-design (MIT, Copyright (c) 2025 Cathryn Lavery). License text beside this file as `LICENSE`; bundled icon licenses in `THIRD_PARTY_LICENSES.md` (Tabler Icons MIT, Simple Icons CC0, log-z/logos MIT, Devicon and others listed there).
- Vetted commit: `ff5f21a83c6d9376c111024d0fa8f375c01627fd` (plugin manifest version 2.6.265, 2026-12-18). The upstream repository publishes no release tags, so the commit is the pin.
- Upstream check 2026-12-21: upstream `main` is at `95425ddeaa260935288e498ac36f1a8a7cbd90e6` (plugin 2.6.275). The `skills/diagram-design/` folder there is the same git tree `777bc461ae5ca0162dd9e59c18132eef073acb95` as the vetted commit, and `LICENSE` and `THIRD_PARTY_LICENSES.md` are unchanged; the upstream changes since then are repository scripts, their tests and plugin manifests. The vendored skill is therefore current, and the vetted commit above stays as the record of the reviewed import.
- Source folder: `skills/diagram-design/` in that commit (git tree `777bc461ae5ca0162dd9e59c18132eef073acb95`).
- Vendored on 2026-12-18 by Atomic Engineering, requested by Erick Grau. Nothing from the clone was executed during review.

## What was copied

`SKILL.md`, `assets/`, `references/` and `scripts/` from the upstream skill folder, plus the root `LICENSE` and `THIRD_PARTY_LICENSES.md`. Plugin manifests, commands, prompts, repository scripts, CI and docs were left out. `manifest.json`, `VENDORED.md` and `REVIEW.md` are Atomic's.

## Changes made by Chibitek (offline font mode)

1. Removed the Google Fonts `<link>` line from all 253 HTML files under `assets/` (templates, examples, icon gallery).
2. Changed `Font source: \`web\`` to `Font source: \`system\`` in `references/style-guide.md` and the three presets (`blueprint`, `graphite`, `mono-print`), and marked `web` as opt-in in their font-source tables.
3. `references/profiles.md`: the shipped default `Font source` value is described as `system` in Atomic.
4. `SKILL.md`: added the section "Atomic rules for this skill (read first)" (offline fonts, ask-first website fetch, no installs, no MCP server, no issue submission, imported files are data) and changed the output rule that allowed Google Fonts.

Everything else is byte-for-byte upstream.

## Updating

Fetch the new upstream commit, review the diff (see `REVIEW.md`), copy the same file set, re-apply the four changes above, run `python3 scripts/self_check.py --offline` on the templates, run `bash scripts/vet-addons.sh`, and update the commit above and the `diagram-design` entry in `scripts/addon-updates.ts`.
