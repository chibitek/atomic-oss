Vendored from https://github.com/DietrichGebert/ponytail at commit 4b36f09
(v5.4.0), MIT License (see LICENSE). Every file here is byte-for-byte the
upstream file. Updated from 4.8.4 (commit 14a0d79) on 2026-12-18 by copying
the same file set from the v5.4.0 tag; `hooks/ponytail-statusline.ps1` is
unchanged upstream and keeps the CRLF line endings it was first committed with.

5.4.0 adds `hooks/ponytail-map.js`, which the activation hook runs (fail-open,
3 s limit) to list existing code for "reuse first". It runs `git ls-files`
locally and makes no network calls, so it ships with the hooks. The new
`hooks/band/` board and `hooks/ponytail-band-import.js` are left out: nothing
in the shipped hooks loads them unless a person types `/ponytail band import`.
The new `skills/ponytail-task-to-pr` skill is not part of the shipped set.

Only the pieces the Claude Code plugin needs are shipped: the Claude and Codex
manifests, skills/, the Claude/Codex hooks and the scripts they load, and the
statusline scripts the activation hook refers to. Other agents' manifests,
tests, docs and image assets are left out.

Atomic loads this copy into Claude bots with `claude --plugin-dir` and injects
skills/ponytail/SKILL.md into every other engine's system prompt (see
shared/addons.ts and server/addons.ts). The iPhone copy in
`ios/Addons/ponytail/skills/` is byte-for-byte this `skills/` folder; update
both together. To update it, vet the new upstream release, copy the same files
unmodified, and change the commit and version above and in shared/addons.ts
and NOTICE.
