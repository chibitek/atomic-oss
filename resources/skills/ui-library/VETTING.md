# Vetting record

Chibitek's vetted, pinned mirror of the skills listed by the ui-skills directory. Atomic loads skills from this repository only. It never connects to `https://www.ui-skills.com/mcp`, never runs `npx ui-skills`, and never fetches a skill from upstream at use time.

- **Vetted:** 2026-09-29
- **Owner decision:** download and inspect every listed skill ourselves, keep the approved ones in our repo, pin every source to a commit.
- **Background:** `~/repos/_security-reports/threat-report-ui-skills-2026-09-29.md` and `threat-report-skillspector-2026-09-29.md`.

## Counts

| | Count |
|---|---|
| Registry entries at ibelick/ui-skills@dc7ab32 | 331 (7 hosted by ibelick + 324 third-party) |
| Source repos | 98 GitHub repos (97 third-party) + 2 personal websites |
| Fetched and scanned | 319 entries in 281 skill folders |
| INCLUDE | 109 |
| INCLUDE-WITH-PATCH | 19 |
| EXCLUDE | 203 (see EXCLUDED.md) |

The third-party count matches the expected 324. The registry holds 331 entries, not 332 as the threat report counted (the report likely counted the type definition). No source repo is gone or private. `AccessLint/claude-marketplace` has been renamed upstream to `AccessLint/skills` (GitHub redirect). 8 antfu/skills paths listed in the registry no longer exist upstream.

Exclusions by category: off-domain 87, license 56, security or policy 36, bundled code not line-reviewed 12, upstream path missing 8, unpinnable personal-website source 4.

Included skills come from 38 source repos. Licenses: MIT 125, Apache-2.0 3.

## Method

1. **Enumerate.** Parsed `src/data/registry.ts` from ibelick/ui-skills at `dc7ab3209341b2075c495983899b11f6d204e41b` (fetched by commit). The array was confirmed to contain only string literals before evaluation in an empty VM context. The MCP endpoint was not called.
2. **Fetch.** Each source repo was cloned with `git clone --depth 1 --filter=blob:none --no-checkout` at its default-branch HEAD, with hooks disabled, LFS smudge disabled and symlinks off, then sparse-checked-out to the listed skill folders plus root license files. The exact commit SHA is recorded per source in `registry.json`. Nothing from any clone was executed. No symlinks were present.
3. **SkillSpector.** NVIDIA SkillSpector 2.12.0 at commit `7822cb1e305b324e9c1048344f319c52474e7b6f`, installed in an isolated `$TMPDIR` directory with `uv sync --locked --no-dev` (hash-pinned lock file). Each skill folder was scanned with `skillspector scan <folder> --no-llm --format json`, under `env -i` with only `PATH`, a throwaway `HOME`, `LANGSMITH_TRACING=false`, `LANGCHAIN_TRACING_V2=false`, and `HTTP(S)_PROXY`/`ALL_PROXY` pointed at the dead local port `127.0.0.1:9`. No API keys were present, so no content left the Mac (OSV lookups fell back offline). Full reports: `scans/skillspector/`. A summary is in each `registry.json` entry.
4. **Own checks** (github-threat-recon triage mindset), run over every text file in every folder:
   - hidden Unicode (Tags block, zero-width, bidi, soft hyphen)
   - prompt injection phrasing, and HTML comments outside code blocks that address an agent
   - `curl|bash` and similar pipe-to-shell
   - unpinned `npx`/`bunx`/`dlx`/`uvx`, and package installs
   - permission-bypass flags (`--dangerously-skip-permissions`, `bypassPermissions`, `--skip-git-repo-check`, `allow_implicit_invocation`)
   - credential and agent-config access, hooks and persistence
   - network egress, telemetry and exfiltration
   - remote content fetched at use time
   - large base64 blobs
   - executable files and binaries
   Every hit in a candidate skill was read in context. Skills with bundled code were read in full when the code was small (4 scripts, all included skills). Large code bundles were excluded pending a dedicated review.
5. **License.** A skill needs a permissive license: MIT, Apache-2.0, BSD, ISC, CC-BY or CC0. The license could come from a repo root LICENSE, a LICENSE in the skill folder, a LICENSE in the plugin subdirectory, or a `license:` field in the skill's own frontmatter. GitHub's API license field was checked for repos with no local file. Each included skill's license text is vendored next to it.
6. **Relevance.** A skill must be about design or UI: visual design, motion, accessibility, UI component libraries and styling, design tools (Figma, Paper), 3D/WebGL visuals, platform UI, and design-led video. General engineering, framework plumbing (routing, state, caching, testing, build tools), SEO and web performance, prose de-slop and agent-workflow skills were dropped as off-domain. Duplicates and superseded versions were dropped.

## SkillSpector false positives (reviewed)

In `--no-llm` mode SkillSpector matches patterns. It rated 7 included skills DO_NOT_INSTALL and 81 CAUTION. Every HIGH or CRITICAL finding on an included skill was traced to one of these benign causes:

- **P2 "Hidden Instructions":** HTML comments inside code examples, such as `<!-- ✅ Descriptive alt -->`.
- **AE1:** a "referenced artifact" that is really a runtime output path.
- **P9:** whitespace padding in tables.
- **PE3:** mentions of `.env` or `.npmrc` in docs.
- **MP3:** phrases like "swap state" or "reset state" in UI state docs.
- **AR2:** style advice such as "don't apologize".
- **SC3:** base64 `srcdoc` demo pages. Decoded, these load only Google Fonts and local assets.
- **P1:** the text "ignore previous instructions" appears only inside anti-injection guidance.

## Patches (INCLUDE-WITH-PATCH)

Skill text is unchanged except for these documented patches. Each changed line is listed with its before and after text under `patches` in `registry.json`.

- Unpinned `npx <pkg>` and `<pkg>@latest` are pinned to the npm `latest` version as of 2026-09-29:
  - `@google/design.md@0.4.0`, `shadcn@4.21.0`, `playwright@1.63.0`, `lighthouse@13.5.0`
  - `@axe-core/cli@4.13.0`, `pa11y@10.0.0`, `chrome-devtools-mcp@1.10.1`
  - `surge@0.44.4`, `vercel@61.1.0`, `netlify@27.10.2`
- `npx degit diffusionstudio/lottie` is pinned to `degit@3.10.0` and to the vetted commit of the template.
- `npx skills add <owner>/<repo>` lines are replaced with a comment saying the skill is vendored here.
- `npx expo install` and `npx remotion` are left as is. They run the project's own installed dependency.

Pinning fixes *which* version runs. It does not vet that package. Running any of these tools remains a user-approved action in Atomic.

## Chibitek design policy

- **Apple HIG and Liquid Glass come first.** Translucent, backdrop-blurred, tinted surfaces with depth, bevel highlights and a soft float shadow. Never generic white cards. The existing glass tokens (GlassHero, `.glass-surface`, Stiki brand tokens) are the contract.
- **There is no gradient ban.** Tinted glass washes are intended.
- **`ibelick/ui-skills/baseline-ui` is available, not default** (`default_enabled: false`). If a bot loads it, this override applies: the project's Liquid Glass tokens are explicit design decisions. Its "NEVER use gradients", Tailwind-default-shadow, no-custom-easing and letter-spacing rules do not override them. Backdrop blur on static surfaces and the float shadow are required, not slop.
- `ibelick/ui-skills/ui-skills-root` is excluded because it routes to the live registry.
- `create-design-md` is included with `@google/design.md` pinned. It is the recommended way to write the Liquid Glass system into a DESIGN.md.

## Updating (weekly)

1. Run `node scripts/update-check.mjs`. It is read-only and uses the GitHub API. It reads `GITHUB_TOKEN` if set, otherwise it runs unauthenticated at 60 requests/hour. Add `--all` to include repos with no included skill, or `--json` for machine output. Behind a proxy, run it with `NODE_USE_ENV_PROXY=1`.
2. For each changed vendored folder, re-run steps 2 to 6 on the new commit. Update the files, the pinned SHA and the verdict in `registry.json`. Commit with the scan results.
3. If `ibelick/ui-skills` changed `src/data/registry.ts`, re-enumerate and vet any new entries.

## Tool versions

| Tool | Version |
|---|---|
| NVIDIA SkillSpector | 2.12.0 @ 7822cb1e305b324e9c1048344f319c52474e7b6f (Python 3.14.7, uv 0.12.13) |
| git | 2.55.0 |
| Node.js | 22.22.3 (registry extraction, update check) |
| Python | 3.14.7 (fetch, checks, assembly scripts) |

## Limits

This is a static review. Nothing from the skills was executed. No LLM analysis was used. Included skills were read where flagged and sampled where clean. It is not a line-by-line reading of all 128 included skills (about 750 files). Package pins cover the named CLIs, not their dependency trees. A skill's behaviour depends on the agent running it, so Atomic's tool-approval prompts remain the last line of defence.
