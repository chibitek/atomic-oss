Vendored from https://github.com/DietrichGebert/ponytail at commit 14a0d79
(v4.8.4), MIT License (see LICENSE). Every file here is byte-for-byte the
upstream file, copied from the vetted copy in atomic-engine/plugins/ponytail.

Only the pieces the Claude Code plugin needs are shipped: the Claude and Codex
manifests, skills/, the Claude/Codex hooks and the scripts they load, and the
statusline scripts the activation hook refers to. Other agents' manifests,
tests, docs and image assets are left out.

Atomic loads this copy into Claude bots with `claude --plugin-dir` and injects
skills/ponytail/SKILL.md into every other engine's system prompt (see
shared/addons.ts and server/addons.ts). To update it, vet the new upstream
release, copy the same files unmodified, and change the commit and version
above and in shared/addons.ts and NOTICE.
