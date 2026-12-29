# Diagram Design: Atomic review record (2026-12-18)

Reviewed commit `ff5f21a83c6d9376c111024d0fa8f375c01627fd` of cathrynlavery/diagram-design, cloned read-only into a scratch folder with hooks disabled.

## License

MIT (root `LICENSE`, and `license: MIT` in the skill front matter and plugin manifest). Compatible with bundling. Third-party icon sets are MIT, CC0 or similar permissive licenses (`THIRD_PARTY_LICENSES.md`).

## Checks

| Check | Result |
| --- | --- |
| Hooks / install scripts | None in the skill folder. No package install scripts. The repository's GitHub workflows and `action.yml` are not vendored. |
| Scripts | 12 Python helpers under `scripts/`, standard library only. No `urlopen`, `requests`, sockets or `eval`/`exec`. `export_png.py` and `export_pdf.py` drive a local headless Chromium through Playwright when it is installed. |
| Network | `report_issue.py` calls the `gh` CLI to list and create GitHub issues (only with `--submit`, or without asking when `DIAGRAM_DESIGN_AUTO_REPORT=1`). Google Fonts `<link>` in templates and examples (removed by Chibitek). Onboarding can fetch a website for brand colors, but only after an explicit trust confirmation. |
| MCP server | `scripts/mcp_server.py` is an optional stdio server exposing check/render/export. Atomic does not register it. |
| Prompt injection | No hidden Unicode (Tags block, zero-width, bidi, soft hyphen) in any file. No instructions aimed at overriding the agent. Onboarding tells the agent to treat fetched page content as untrusted data. Imported diagram files are parsed as data. |
| Secrets / paths | No secrets or personal paths found. |

## Verdict

Acceptable to bundle with the Chibitek changes in `VENDORED.md`: offline fonts by default, ask-first website fetch kept, no Playwright installs, no MCP registration and no upstream issue submission. SkillSpector results are recorded in the PR.
