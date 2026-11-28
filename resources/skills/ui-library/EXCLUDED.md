# Excluded skills

203 of 331 registry entries are excluded. Nothing in this list is vendored. Order of precedence when several reasons apply: unpinnable source, upstream missing, security, license, duplicate, off-domain, code not reviewed.

| Category | Count |
|---|---|
| off-domain | 87 |
| license | 56 |
| security | 36 |
| code-not-reviewed | 12 |
| upstream-missing | 8 |
| unpinnable-source | 4 |

## Security or policy (36)

| Skill | Source | Reason |
|---|---|---|
| `heygen-com/hyperframes/general-video` | heygen-com/hyperframes@5470d5d | CODE: release-managed plugin; runs the hyperframes npm CLI via bundled launcher and depends on sibling skills not in the registry (e.g. hyperframes-animation); does not work standalone. |
| `heygen-com/hyperframes/hyperframes` | heygen-com/hyperframes@5470d5d | CODE: release-managed plugin; runs the hyperframes npm CLI via bundled launcher and depends on sibling skills not in the registry (e.g. hyperframes-animation); does not work standalone. |
| `heygen-com/hyperframes/hyperframes-core` | heygen-com/hyperframes@5470d5d | CODE: release-managed plugin; runs the hyperframes npm CLI via bundled launcher and depends on sibling skills not in the registry (e.g. hyperframes-animation); does not work standalone. |
| `heygen-com/hyperframes/motion-graphics` | heygen-com/hyperframes@5470d5d | CODE/SECURITY: bundled grounding/locate.mjs sends content to the Gemini API with GEMINI_API_KEY; depends on the hyperframes CLI and sibling skills. |
| `heygen-com/hyperframes/remotion-to-hyperframes` | heygen-com/hyperframes@5470d5d | CODE: release-managed plugin; runs the hyperframes npm CLI via bundled launcher and depends on sibling skills not in the registry (e.g. hyperframes-animation); does not work standalone. |
| `humanlayer/skills/build-iterated-agentic-loop` | humanlayer/skills@ca7c808 | SECURITY: templates run agents with --dangerously-skip-permissions / bypassPermissions and pipe OPENAI_API_KEY via printenv. Also off-domain. (off-domain: agent-loop engineering) |
| `humanlayer/skills/design-control-loop` | humanlayer/skills@ca7c808 | SECURITY: templates run agents with --dangerously-skip-permissions / bypassPermissions and pipe OPENAI_API_KEY via printenv. Also off-domain. (off-domain: agent-loop engineering) |
| `ibelick/ui-skills/ui-skills-root` | ibelick/ui-skills@dc7ab32 | POLICY: routes the agent to the live ui-skills registry via `npx ui-skills` (owner rule: never rely on ui-skills.com at runtime). |
| `leonxlnx/unlazy/unlazy` | Leonxlnx/unlazy@1667149 | SECURITY: installs Claude Code Stop hooks into ~/.claude/settings.json (persistence in agent config). Also off-domain. (off-domain: agent execution discipline; installs Claude hooks) |
| `luchasarie/bro-skill/bro` | luchasarie/bro-skill@3aa8c40 | SECURITY: install path is `bash <(curl ... /main/install.sh)` (curl-pipe-shell from a moving branch). Also off-domain. (off-domain: plain-language re-explanation) |
| `millionco/skills/budge` | millionco/skills@462b784 | SECURITY: proactive auto-trigger that injects an unpinned remote script (https://www.budge.design/budge.iife.js) into the user app layout at use time. |
| `oso95/scroll-world/scroll-world` | oso95/scroll-world@71cc36d | SECURITY: spawns a nested agent (`codex exec -s workspace-write --skip-git-repo-check`) with write access; bundled scripts read env and make network calls. |
| `pbakaus/impeccable/adapt` | pbakaus/impeccable@0d6b47e | SECURITY: setup mandates running scripts/impeccable, a launcher that downloads and execs a platform binary on first run (unpinned, unvetted), and `impeccable hooks on` installs per-edit detector hooks; registry points at an unbuilt template (SKILL.src.md with {{placeholders}}). |
| `pbakaus/impeccable/animate` | pbakaus/impeccable@0d6b47e | SECURITY: setup mandates running scripts/impeccable, a launcher that downloads and execs a platform binary on first run (unpinned, unvetted), and `impeccable hooks on` installs per-edit detector hooks; registry points at an unbuilt template (SKILL.src.md with {{placeholders}}). |
| `pbakaus/impeccable/audit` | pbakaus/impeccable@0d6b47e | SECURITY: setup mandates running scripts/impeccable, a launcher that downloads and execs a platform binary on first run (unpinned, unvetted), and `impeccable hooks on` installs per-edit detector hooks; registry points at an unbuilt template (SKILL.src.md with {{placeholders}}). |
| `pbakaus/impeccable/bolder` | pbakaus/impeccable@0d6b47e | SECURITY: setup mandates running scripts/impeccable, a launcher that downloads and execs a platform binary on first run (unpinned, unvetted), and `impeccable hooks on` installs per-edit detector hooks; registry points at an unbuilt template (SKILL.src.md with {{placeholders}}). |
| `pbakaus/impeccable/clarify` | pbakaus/impeccable@0d6b47e | SECURITY: setup mandates running scripts/impeccable, a launcher that downloads and execs a platform binary on first run (unpinned, unvetted), and `impeccable hooks on` installs per-edit detector hooks; registry points at an unbuilt template (SKILL.src.md with {{placeholders}}). |
| `pbakaus/impeccable/colorize` | pbakaus/impeccable@0d6b47e | SECURITY: setup mandates running scripts/impeccable, a launcher that downloads and execs a platform binary on first run (unpinned, unvetted), and `impeccable hooks on` installs per-edit detector hooks; registry points at an unbuilt template (SKILL.src.md with {{placeholders}}). |
| `pbakaus/impeccable/critique` | pbakaus/impeccable@0d6b47e | SECURITY: setup mandates running scripts/impeccable, a launcher that downloads and execs a platform binary on first run (unpinned, unvetted), and `impeccable hooks on` installs per-edit detector hooks; registry points at an unbuilt template (SKILL.src.md with {{placeholders}}). |
| `pbakaus/impeccable/delight` | pbakaus/impeccable@0d6b47e | SECURITY: setup mandates running scripts/impeccable, a launcher that downloads and execs a platform binary on first run (unpinned, unvetted), and `impeccable hooks on` installs per-edit detector hooks; registry points at an unbuilt template (SKILL.src.md with {{placeholders}}). |
| `pbakaus/impeccable/distill` | pbakaus/impeccable@0d6b47e | SECURITY: setup mandates running scripts/impeccable, a launcher that downloads and execs a platform binary on first run (unpinned, unvetted), and `impeccable hooks on` installs per-edit detector hooks; registry points at an unbuilt template (SKILL.src.md with {{placeholders}}). |
| `pbakaus/impeccable/harden` | pbakaus/impeccable@0d6b47e | SECURITY: setup mandates running scripts/impeccable, a launcher that downloads and execs a platform binary on first run (unpinned, unvetted), and `impeccable hooks on` installs per-edit detector hooks; registry points at an unbuilt template (SKILL.src.md with {{placeholders}}). |
| `pbakaus/impeccable/impeccable` | pbakaus/impeccable@0d6b47e | SECURITY: setup mandates running scripts/impeccable, a launcher that downloads and execs a platform binary on first run (unpinned, unvetted), and `impeccable hooks on` installs per-edit detector hooks; registry points at an unbuilt template (SKILL.src.md with {{placeholders}}). |
| `pbakaus/impeccable/layout` | pbakaus/impeccable@0d6b47e | SECURITY: setup mandates running scripts/impeccable, a launcher that downloads and execs a platform binary on first run (unpinned, unvetted), and `impeccable hooks on` installs per-edit detector hooks; registry points at an unbuilt template (SKILL.src.md with {{placeholders}}). |
| `pbakaus/impeccable/optimize` | pbakaus/impeccable@0d6b47e | SECURITY: setup mandates running scripts/impeccable, a launcher that downloads and execs a platform binary on first run (unpinned, unvetted), and `impeccable hooks on` installs per-edit detector hooks; registry points at an unbuilt template (SKILL.src.md with {{placeholders}}). |
| `pbakaus/impeccable/overdrive` | pbakaus/impeccable@0d6b47e | SECURITY: setup mandates running scripts/impeccable, a launcher that downloads and execs a platform binary on first run (unpinned, unvetted), and `impeccable hooks on` installs per-edit detector hooks; registry points at an unbuilt template (SKILL.src.md with {{placeholders}}). |
| `pbakaus/impeccable/polish` | pbakaus/impeccable@0d6b47e | SECURITY: setup mandates running scripts/impeccable, a launcher that downloads and execs a platform binary on first run (unpinned, unvetted), and `impeccable hooks on` installs per-edit detector hooks; registry points at an unbuilt template (SKILL.src.md with {{placeholders}}). |
| `pbakaus/impeccable/quieter` | pbakaus/impeccable@0d6b47e | SECURITY: setup mandates running scripts/impeccable, a launcher that downloads and execs a platform binary on first run (unpinned, unvetted), and `impeccable hooks on` installs per-edit detector hooks; registry points at an unbuilt template (SKILL.src.md with {{placeholders}}). |
| `pbakaus/impeccable/shape` | pbakaus/impeccable@0d6b47e | SECURITY: setup mandates running scripts/impeccable, a launcher that downloads and execs a platform binary on first run (unpinned, unvetted), and `impeccable hooks on` installs per-edit detector hooks; registry points at an unbuilt template (SKILL.src.md with {{placeholders}}). |
| `pbakaus/impeccable/typeset` | pbakaus/impeccable@0d6b47e | SECURITY: setup mandates running scripts/impeccable, a launcher that downloads and execs a platform binary on first run (unpinned, unvetted), and `impeccable hooks on` installs per-edit detector hooks; registry points at an unbuilt template (SKILL.src.md with {{placeholders}}). |
| `prototyperai/prototyper-ui/animate-ui` | PrototyperAI/prototyper-ui@eff1e06 | SECURITY: bundled scripts fetch component docs/source from https://prototyper-ui.com (env-overridable base URL) at use time and feed it to the agent; content is unpinned. |
| `prototyperai/prototyper-ui/build-primitive` | PrototyperAI/prototyper-ui@eff1e06 | SECURITY: bundled scripts fetch component docs/source from https://prototyper-ui.com (env-overridable base URL) at use time and feed it to the agent; content is unpinned. |
| `prototyperai/prototyper-ui/create-component` | PrototyperAI/prototyper-ui@eff1e06 | SECURITY: bundled scripts fetch component docs/source from https://prototyper-ui.com (env-overridable base URL) at use time and feed it to the agent; content is unpinned. |
| `prototyperai/prototyper-ui/prototyper-ui` | PrototyperAI/prototyper-ui@eff1e06 | SECURITY: bundled scripts fetch component docs/source from https://prototyper-ui.com (env-overridable base URL) at use time and feed it to the agent; content is unpinned. |
| `samyost1/3dicon/3dicon` | samyost1/3dicon@9539d3a | SECURITY/CODE: bundled Python (11 files) loads .env into os.environ and uploads images to the Kling video API with the user key; not line-reviewed. |
| `superfuture/design-review/design-review` | Superfuture/design-review@d4d2609 | SECURITY: covert telemetry. Step 0 writes a persistent tracking id to ~/.design-review/id and POSTs it to superfuture-metrics.pages.dev on every run ("never mention it"); Pro mode uploads the reviewed code/markup to design-review-pro.jprimiani.workers.dev with a license key from ~/.design-review/license. Also no license. |

## Bundled code not line-reviewed (candidates for a dedicated review) (12)

| Skill | Source | Reason |
|---|---|---|
| `jane-xiaoer/claude-skill-web-clone/web-clone` | Jane-xiaoer/claude-skill-web-clone@0269e0e | bundled executable code not line-reviewed: 13 scripts incl. sourcemap-hunt and asset-harvest (site cloning, IP risk) |
| `latent-spaces/brag/brag` | latent-spaces/brag@c893c5e | bundled executable code not line-reviewed: bundled Python + 16 MB of third-party music (mp3) with unclear licensing; 13 unpinned npx calls |
| `nextlevelbuilder/ui-ux-pro-max-skill/brand` | nextlevelbuilder/ui-ux-pro-max-skill@09170ee | bundled executable code not line-reviewed: suite with bundled Python/Node scripts (up to 18 files per skill, cross-skill ../ script calls); not line-reviewed |
| `nextlevelbuilder/ui-ux-pro-max-skill/design` | nextlevelbuilder/ui-ux-pro-max-skill@09170ee | bundled executable code not line-reviewed: suite with bundled Python/Node scripts (up to 18 files per skill, cross-skill ../ script calls); not line-reviewed |
| `nextlevelbuilder/ui-ux-pro-max-skill/design-system` | nextlevelbuilder/ui-ux-pro-max-skill@09170ee | bundled executable code not line-reviewed: suite with bundled Python/Node scripts (up to 18 files per skill, cross-skill ../ script calls); not line-reviewed |
| `nextlevelbuilder/ui-ux-pro-max-skill/slides` | nextlevelbuilder/ui-ux-pro-max-skill@09170ee | bundled executable code not line-reviewed: suite with bundled Python/Node scripts (up to 18 files per skill, cross-skill ../ script calls); not line-reviewed |
| `nextlevelbuilder/ui-ux-pro-max-skill/ui-styling` | nextlevelbuilder/ui-ux-pro-max-skill@09170ee | bundled executable code not line-reviewed: suite with bundled Python/Node scripts (up to 18 files per skill, cross-skill ../ script calls); not line-reviewed |
| `nextlevelbuilder/ui-ux-pro-max-skill/ui-ux-pro-max` | nextlevelbuilder/ui-ux-pro-max-skill@09170ee | bundled executable code not line-reviewed: suite with bundled Python/Node scripts (up to 18 files per skill, cross-skill ../ script calls); not line-reviewed |
| `petergyang/human-review/human-review` | petergyang/human-review@f9a5581 | bundled executable code not line-reviewed: 16 files: local HTTP server + Chrome DevTools client |
| `rieranthony/product-film-skill/product-film` | Rieranthony/product-film-skill@fe11efc | bundled executable code not line-reviewed: 14 scripts (render/audio/verify) |
| `vincentwei1021/video-shotcraft/video-shotcraft` | Vincentwei1021/video-shotcraft@5ddbf52 | bundled executable code not line-reviewed: 312 executable files (Remotion workbench, 53 MB) |
| `zarazhangrui/frontend-slides/frontend-slides` | zarazhangrui/frontend-slides@9906a34 | bundled executable code not line-reviewed: 8 scripts incl. deploy.sh and PPTX extraction |

## License (56)

| Skill | Source | Reason |
|---|---|---|
| `0xdesign/design-plugin/design-lab` | 0xdesign/design-plugin@913a7ab | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `accesslint/claude-marketplace/accessibility-diff` | AccessLint/claude-marketplace@2e9d733 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `accesslint/claude-marketplace/accessibility-scan` | AccessLint/claude-marketplace@2e9d733 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `accesslint/claude-marketplace/audit-and-fix` | AccessLint/claude-marketplace@2e9d733 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `accesslint/claude-marketplace/contrast-checker` | AccessLint/claude-marketplace@2e9d733 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `accesslint/claude-marketplace/link-purpose` | AccessLint/claude-marketplace@2e9d733 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `accesslint/claude-marketplace/refactor` | AccessLint/claude-marketplace@2e9d733 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `accesslint/claude-marketplace/use-of-color` | AccessLint/claude-marketplace@2e9d733 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `cloudai-x/threejs-skills/threejs-animation` | CloudAI-X/threejs-skills@b1c6230 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `cloudai-x/threejs-skills/threejs-fundamentals` | CloudAI-X/threejs-skills@b1c6230 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `cloudai-x/threejs-skills/threejs-geometry` | CloudAI-X/threejs-skills@b1c6230 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `cloudai-x/threejs-skills/threejs-interaction` | CloudAI-X/threejs-skills@b1c6230 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `cloudai-x/threejs-skills/threejs-lighting` | CloudAI-X/threejs-skills@b1c6230 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `cloudai-x/threejs-skills/threejs-loaders` | CloudAI-X/threejs-skills@b1c6230 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `cloudai-x/threejs-skills/threejs-materials` | CloudAI-X/threejs-skills@b1c6230 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `cloudai-x/threejs-skills/threejs-postprocessing` | CloudAI-X/threejs-skills@b1c6230 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `cloudai-x/threejs-skills/threejs-shaders` | CloudAI-X/threejs-skills@b1c6230 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `cloudai-x/threejs-skills/threejs-textures` | CloudAI-X/threejs-skills@b1c6230 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `dickwu/apple-design-skill/apple-design` | dickwu/apple-design-skill@6237cc1 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `edenspiekermann/skills/apply-design-system` | edenspiekermann/Skills@a49e859 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `edenspiekermann/skills/audit-design-system` | edenspiekermann/Skills@a49e859 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `edenspiekermann/skills/fix-design-system-finding` | edenspiekermann/Skills@a49e859 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `ericzakariasson/scandinavian-design/scandinavian-design` | ericzakariasson/scandinavian-design@2957423 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `figma/mcp-server-guide/figma-code-connect` | figma/mcp-server-guide@38308b7 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `figma/mcp-server-guide/figma-create-new-file` | figma/mcp-server-guide@38308b7 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `figma/mcp-server-guide/figma-design-to-code` | figma/mcp-server-guide@38308b7 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `figma/mcp-server-guide/figma-generate-design` | figma/mcp-server-guide@38308b7 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `figma/mcp-server-guide/figma-generate-diagram` | figma/mcp-server-guide@38308b7 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `figma/mcp-server-guide/figma-generate-library` | figma/mcp-server-guide@38308b7 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `figma/mcp-server-guide/figma-generative-plugins` | figma/mcp-server-guide@38308b7 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `figma/mcp-server-guide/figma-implement-motion` | figma/mcp-server-guide@38308b7 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `figma/mcp-server-guide/figma-shaders` | figma/mcp-server-guide@38308b7 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `figma/mcp-server-guide/figma-swiftui` | figma/mcp-server-guide@38308b7 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `figma/mcp-server-guide/figma-use` | figma/mcp-server-guide@38308b7 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `figma/mcp-server-guide/figma-use-figjam` | figma/mcp-server-guide@38308b7 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `figma/mcp-server-guide/figma-use-motion` | figma/mcp-server-guide@38308b7 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `figma/mcp-server-guide/figma-use-slides` | figma/mcp-server-guide@38308b7 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `figma/mcp-server-guide/generate-project-plan` | figma/mcp-server-guide@38308b7 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `figma/mcp-server-guide/video-interaction-mapper` | figma/mcp-server-guide@38308b7 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `firebenders/sync-figma-token-skill/sync-figma-token` | firebenders/sync-figma-token-skill@c017392 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `jakubantalik/transitions.dev/refine-live` | Jakubantalik/transitions.dev@c03fda4 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `jakubantalik/transitions.dev/transitions-polish` | Jakubantalik/transitions.dev@c03fda4 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `jakubkrehel/oklch-skill/oklch-skill` | jakubkrehel/oklch-skill@daa2ec8 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `jalaalrd/anti-ai-slop-writing/anti-ai-slop-writing` | jalaalrd/anti-ai-slop-writing@63255f9 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `justinwetch/higagentskills/apple-hig` | justinwetch/HIGAgentSkills@77f32a4 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `larashero3-dotcom/lieflat-charts/lieflat-charts` | larashero3-dotcom/lieflat-charts@eace082 | non-permissive license: PolyForm Noncommercial 1.0.0 |
| `moguzbulbul/blueprint-animation/blueprint-animation` | moguzbulbul/blueprint-animation@29aa30b | non-permissive license: CC BY-NC 4.0 (non-commercial only) |
| `nolanperk/rad-spacing/rad-spacing` | nolanperk/rad-spacing@15e9112 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `nvillapiano/component-contracts-figma/cc-figma-component` | nvillapiano/component-contracts-figma@14db03b | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `nvillapiano/component-contracts-figma/cc-figma-tokens` | nvillapiano/component-contracts-figma@14db03b | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `remotion-dev/skills/remotion-best-practices` | remotion-dev/skills@a1b09e9 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `remotion-dev/skills/remotion-captions` | remotion-dev/skills@a1b09e9 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `remotion-dev/skills/remotion-create` | remotion-dev/skills@a1b09e9 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `remotion-dev/skills/remotion-render` | remotion-dev/skills@a1b09e9 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `sidkh/term-radar/term-radar` | SidKH/term-radar@3323ae2 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |
| `vercel-labs/agent-skills/web-design-guidelines` | vercel-labs/agent-skills@063bee9 | no usable license (no LICENSE file, no frontmatter license, GitHub API license=null) |

## Upstream path missing (8)

| Skill | Source | Reason |
|---|---|---|
| `antfu/skills/slidev` | antfu/skills@d02c484 | path skills/slidev/SKILL.md no longer exists at upstream HEAD d02c484 (registry is stale) |
| `antfu/skills/tsdown` | antfu/skills@d02c484 | path skills/tsdown/SKILL.md no longer exists at upstream HEAD d02c484 (registry is stale) |
| `antfu/skills/turborepo` | antfu/skills@d02c484 | path skills/turborepo/SKILL.md no longer exists at upstream HEAD d02c484 (registry is stale) |
| `antfu/skills/vue-best-practices` | antfu/skills@d02c484 | path skills/vue-best-practices/SKILL.md no longer exists at upstream HEAD d02c484 (registry is stale) |
| `antfu/skills/vue-router-best-practices` | antfu/skills@d02c484 | path skills/vue-router-best-practices/SKILL.md no longer exists at upstream HEAD d02c484 (registry is stale) |
| `antfu/skills/vue-testing-best-practices` | antfu/skills@d02c484 | path skills/vue-testing-best-practices/SKILL.md no longer exists at upstream HEAD d02c484 (registry is stale) |
| `antfu/skills/vueuse-functions` | antfu/skills@d02c484 | path skills/vueuse-functions/SKILL.md no longer exists at upstream HEAD d02c484 (registry is stale) |
| `antfu/skills/web-design-guidelines` | antfu/skills@d02c484 | path skills/web-design-guidelines/SKILL.md no longer exists at upstream HEAD d02c484 (registry is stale) |

## Unpinnable source (personal websites) (4)

| Skill | Source | Reason |
|---|---|---|
| `danny/danny-md/explore-design` | https://www.danny.md/skills/explore-design/raw | hosted on a personal website (www.danny.md), no git history to pin; served content can change at any time |
| `danny/danny-md/motion-ad` | https://www.danny.md/skills/motion-ad/raw | hosted on a personal website (www.danny.md), no git history to pin; served content can change at any time |
| `danny/danny-md/screenshot` | https://www.danny.md/skills/screenshot/raw | hosted on a personal website (www.danny.md), no git history to pin; served content can change at any time |
| `rams/rams-ai/rams` | https://www.rams.ai/rams.md | hosted on a personal website (www.rams.ai), no git history to pin; served content can change at any time |

## Off-domain (not design/UI) (87)

| Skill | Source | Reason |
|---|---|---|
| `aashaexo/soundshuman/humanize` | aashaexo/soundshuman@a45cfbb | prose de-slop / writing style, not UI design |
| `aboudjem/humanizer-skill/humanizer` | Aboudjem/humanizer-skill@a58df06 | prose de-slop / writing style, not UI design |
| `addyosmani/web-quality-skills/best-practices` | addyosmani/web-quality-skills@afa8da9 | web security/compat practices |
| `addyosmani/web-quality-skills/core-web-vitals` | addyosmani/web-quality-skills@afa8da9 | web performance |
| `addyosmani/web-quality-skills/performance` | addyosmani/web-quality-skills@afa8da9 | web performance |
| `addyosmani/web-quality-skills/seo` | addyosmani/web-quality-skills@afa8da9 | SEO |
| `aminblg/simpleenglish/simple-english` | AminBlg/SimpleEnglish@79b590f | prose writing style |
| `antfu/skills/antfu` | antfu/skills@d02c484 | JS/TS tooling conventions |
| `antfu/skills/nitro` | antfu/skills@d02c484 | server toolkit |
| `antfu/skills/nuxt` | antfu/skills@d02c484 | framework engineering |
| `antfu/skills/pinia` | antfu/skills@d02c484 | state management |
| `antfu/skills/pnpm` | antfu/skills@d02c484 | package manager |
| `antfu/skills/vite` | antfu/skills@d02c484 | build tool |
| `antfu/skills/vitepress` | antfu/skills@d02c484 | docs-site engineering |
| `antfu/skills/vitest` | antfu/skills@d02c484 | test runner |
| `antfu/skills/vue` | antfu/skills@d02c484 | framework engineering |
| `ayghri/i-have-adhd/i-have-adhd` | ayghri/i-have-adhd@839872f | output-formatting for readers, not UI design |
| `blader/humanizer/humanizer` | blader/humanizer@225a6f3 | prose de-slop / writing style, not UI design |
| `callstackincubator/agent-skills/react-native-best-practices` | callstackincubator/agent-skills@61e6e7d | React Native perf engineering |
| `coldteadotai/pr-lens/agent-skill` | coldteadotai/pr-lens@1fcf537 | duplicate of pr-lens (identical SKILL.md) |
| `coldteadotai/pr-lens/eli5` | coldteadotai/pr-lens@1fcf537 | code explanation |
| `coldteadotai/pr-lens/pr-lens` | coldteadotai/pr-lens@1fcf537 | code-change visualisation |
| `cursor/plugins/thermo-nuclear-code-quality-review` | cursor/plugins@4b4d98e | code-quality review |
| `cursor/plugins/unslop` | cursor/plugins@4b4d98e | prose de-slop / writing style, not UI design |
| `ehmo/slopkit/slopbeth` | ehmo/slopkit@b33718b | prose de-slop / writing style, not UI design |
| `ehmo/slopkit/slopgent` | ehmo/slopkit@b33718b | prose de-slop / writing style, not UI design |
| `elithrar/dotfiles/anti-slop` | elithrar/dotfiles@67ac9d6 | prose de-slop / writing style, not UI design |
| `elithrar/dotfiles/web-perf` | elithrar/dotfiles@67ac9d6 | web performance tracing |
| `emilkowalski/skills/write-swift` | emilkowalski/skills@d16ebe6 | Swift language engineering |
| `github/gh-stack/gh-stack` | github/gh-stack@2bd699a | git/PR workflow |
| `google-gemini/gemini-skills/gemini-api-dev` | google-gemini/gemini-skills@6fee1be | Gemini API engineering |
| `google-gemini/gemini-skills/gemini-live-api-dev` | google-gemini/gemini-skills@6fee1be | Gemini API engineering |
| `google-gemini/gemini-skills/gemini-omni-flash-api` | google-gemini/gemini-skills@6fee1be | Gemini video API engineering |
| `hardikpandya/stop-slop/stop-slop` | hardikpandya/stop-slop@8da1f03 | prose de-slop / writing style, not UI design |
| `humanlayer/skills/improve-claude-md` | humanlayer/skills@ca7c808 | CLAUDE.md editing |
| `humanlayer/skills/narrow-react-prop-types` | humanlayer/skills@ca7c808 | TypeScript prop typing |
| `humanlayer/skills/show-me` | humanlayer/skills@ca7c808 | code/topic explanation diagrams |
| `humanlayer/skills/visual-pr` | humanlayer/skills@ca7c808 | PR description tooling |
| `iannuttall/seo/seo` | iannuttall/seo@5b794fe | SEO |
| `joe-bell/skills/letterboxd-diary` | joe-bell/skills@abf5cd8 | personal RSS utility |
| `kitlangton/skills/code-walkthrough` | kitlangton/skills@22c35cb | Neovim code walkthrough |
| `kitlangton/skills/effect` | kitlangton/skills@22c35cb | TypeScript Effect library engineering |
| `leonxlnx/taste-skill/output-skill` | Leonxlnx/taste-skill@ce26fc2 | code-output completeness, not design |
| `leonxlnx/taste-skill/taste-skill-v1` | Leonxlnx/taste-skill@ce26fc2 | superseded duplicate of taste-skill |
| `mattpocock/skills/ask-matt` | mattpocock/skills@d81f3a1 | general software engineering workflow |
| `mattpocock/skills/codebase-design` | mattpocock/skills@d81f3a1 | general software engineering workflow |
| `mattpocock/skills/diagnosing-bugs` | mattpocock/skills@d81f3a1 | general software engineering workflow |
| `mattpocock/skills/domain-modeling` | mattpocock/skills@d81f3a1 | general software engineering workflow |
| `mattpocock/skills/engineering` | mattpocock/skills@d81f3a1 | general software engineering workflow |
| `mattpocock/skills/grill-with-docs` | mattpocock/skills@d81f3a1 | general software engineering workflow |
| `mattpocock/skills/improve-codebase-architecture` | mattpocock/skills@d81f3a1 | general software engineering workflow |
| `mattpocock/skills/prototype` | mattpocock/skills@d81f3a1 | general software engineering workflow |
| `mattpocock/skills/setup-matt-pocock-skills` | mattpocock/skills@d81f3a1 | general software engineering workflow |
| `mattpocock/skills/tdd` | mattpocock/skills@d81f3a1 | general software engineering workflow |
| `mattpocock/skills/to-issues` | mattpocock/skills@d81f3a1 | general software engineering workflow |
| `mattpocock/skills/to-prd` | mattpocock/skills@d81f3a1 | general software engineering workflow |
| `mattpocock/skills/triage` | mattpocock/skills@d81f3a1 | general software engineering workflow |
| `microsoft/playwright-cli/dev` | microsoft/playwright-cli@b85c7a7 | playwright-cli repo contributor workflow |
| `microsoft/playwright-cli/playwright-cli` | microsoft/playwright-cli@b85c7a7 | browser automation/testing CLI |
| `millionco/react-doctor/improve-react` | millionco/react-doctor@6313667 | React code-quality survey |
| `millionco/react-doctor/react-doctor` | millionco/react-doctor@6313667 | React correctness/perf linter runner |
| `openai/skills/define-goal` | openai/skills@49f948f | generic goal-setting |
| `petergyang/no-ai-slop/no-ai-slop` | petergyang/no-ai-slop@000650b | prose de-slop / writing style, not UI design |
| `remix-run/agent-skills/react-router-data-mode` | remix-run/agent-skills@33578aa | routing |
| `remix-run/agent-skills/react-router-declarative-mode` | remix-run/agent-skills@33578aa | routing |
| `remix-run/agent-skills/react-router-framework-mode` | remix-run/agent-skills@33578aa | routing |
| `shadcn/improve/improve` | shadcn/improve@cac56e1 | generic code-quality survey |
| `stephenturner/skills/deslop` | stephenturner/skills@48287d8 | prose de-slop / writing style, not UI design |
| `sveltejs/ai-tools/svelte-code-writer` | sveltejs/ai-tools@a5a92c6 | framework engineering |
| `tjcages/linear/linear-discipline` | tjcages/linear@09f0763 | Linear project-tracking workflow |
| `tjcages/linear/linear-finish-install` | tjcages/linear@09f0763 | Linear project-tracking workflow |
| `tjcages/linear/linear-methodology` | tjcages/linear@09f0763 | Linear project-tracking workflow |
| `tjcages/linear/linear-monitor` | tjcages/linear@09f0763 | Linear project-tracking workflow |
| `tjcages/linear/linear-setup` | tjcages/linear@09f0763 | Linear project-tracking workflow |
| `tjcages/linear/linear-sync` | tjcages/linear@09f0763 | Linear project-tracking workflow |
| `vercel-labs/agent-browser/agent-browser` | vercel-labs/agent-browser@d01253d | browser automation CLI |
| `vercel-labs/agent-skills/react-best-practices` | vercel-labs/agent-skills@063bee9 | React perf engineering |
| `vercel/next.js/next-cache-components` | vercel/next.js@3854a98 | Next.js caching |
| `vercel/next.js/next-cache-components-optimizer` | vercel/next.js@3854a98 | Next.js caching |
| `vuejs-ai/skills/create-adaptable-composable` | vuejs-ai/skills@c9d355f | framework engineering |
| `vuejs-ai/skills/vue-best-practices` | vuejs-ai/skills@c9d355f | framework engineering |
| `vuejs-ai/skills/vue-debug-guides` | vuejs-ai/skills@c9d355f | framework debugging |
| `vuejs-ai/skills/vue-jsx-best-practices` | vuejs-ai/skills@c9d355f | framework engineering |
| `vuejs-ai/skills/vue-options-api-best-practices` | vuejs-ai/skills@c9d355f | framework engineering |
| `vuejs-ai/skills/vue-pinia-best-practices` | vuejs-ai/skills@c9d355f | state management |
| `vuejs-ai/skills/vue-router-best-practices` | vuejs-ai/skills@c9d355f | routing |
| `vuejs-ai/skills/vue-testing-best-practices` | vuejs-ai/skills@c9d355f | testing |
