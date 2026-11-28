# Vendored skill

`SKILL.md` and `references/` are copied verbatim, unmodified, from Chibitek's own
`github-threat-recon` skill (anthropic-skills plugin, as distributed through the
Claude desktop skills-plugin cache). Vendored on 2026-09-29; updated to 1.2.0 on 2026-10-16 (OWASP Agentic Top 10 2026, verified 2025-2026 incidents, Claude-org vetting rule).

Before copying, every file was read in full and scanned for secrets, tokens,
personal or machine-specific paths, URLs and hidden Unicode (bidi, zero-width and
Tags-block characters). Nothing was found, so nothing was removed. The only paths
in the text are generic examples (`/tmp/recon_target`, `./threat-report-<name>-<date>.md`).

SHA-256 of the vendored files:

| File | SHA-256 |
| --- | --- |
| `SKILL.md` | `ddd722f3b9cb74aefaa3e4c288594ea360c5955daec8f43396b5130f741644a9` |
| `references/ai-targeted-attacks.md` | `563a28f9a2b3bcb539f8c4a5762923efd33ff65ef7d68c1b29099c10c0ca039b` |
| `references/feature-extractor.md` | `6b7e330b48800d78f2c756660a4fcc26d12d8f391c6d6b3cd9c4ae21cb7c0162` |
| `references/reconstruction-protocol.md` | `07b89f66b9ae4eac647a82eaf4cc484316efc0f02bb3b3cda56837eef3844235` |
| `references/report-template.md` | `91bfb4e7dfdf1d105751367ff409c1c2d8cd9fde77e8b4969e3117bca677e4ec` |
| `references/threat-taxonomy.md` | `8fd0e8e52f2ade981f840ea42cffe41199a46a021cc9cd3173298df44bcde856` |

`manifest.json` is Atomic's: it names the add-on capability
(`addon:github-threat-recon`, shared/addons.ts) so the skill loads only for bots
the "GitHub threat review" add-on applies to. The add-on's delivery is `scan`:
the skill's mechanical checks run as code (server/threat-scan) before installs
and behind the `threat_scan` tool, and this text reaches a model only inside a
scan result that needs judgment, or when the person asks for a deep review. The
trigger terms apply only to engines without Atomic's tools. The skill is
Chibitek's own work, shipped under Atomic's
Apache-2.0 license. It has no upstream release to watch; update it by copying the
files again, refreshing the table above and bumping `version` in `manifest.json`
and `shared/addons.ts`.

SkillSpector 2.12.0 (commit 7822cb1, `--no-llm`, scrubbed environment, dead
proxy) rates this skill DO_NOT_INSTALL on 16 HIGH pattern matches. Every one was
read: each is an indicator the skill teaches a reviewer to look for (`~/.npmrc`,
`~/.kube/config`, `169.254.169.254`, `metadata.google.internal`, `curl | sh`), a
cleanup line in its own example commands (`rm -rf .git` in a scratch clone,
`rm -f /tmp/_canary.txt`), or a note that a reference file was only partly
scanned. None is an instruction to the reading agent. The weekly
`.github/workflows/addon-vetting.yml` scan will keep reporting them.
