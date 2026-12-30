# Atomic agent notes

Before claiming a server or conversation change works, follow
[`docs/verification/README.md`](docs/verification/README.md). Always launch an
isolated fixture; never verify mutations against the user's live app or data.

More specific `AGENTS.md` files override this note within their directories.

## LOCK 2026-10-07: Code first, not AI first

Owner: Erick Grau. Applies to every change in this repo. Full text:
[`docs/locks/CODE-FIRST-NOT-AI-FIRST-2026-10-07.md`](docs/locks/CODE-FIRST-NOT-AI-FIRST-2026-10-07.md)
(also kept in the shared agent memory as `/workspace/locks/CODE-FIRST-NOT-AI-FIRST-2026-10-07.md`).

- Build features with deterministic code: settings, defaults, routing,
  shortcuts, checks, scoring, parsing, validation and integrations are plain
  code with tests. If it could be a rule list, regex, lookup table or
  algorithm, it is code.
- Use AI to write the best and most secure code for the feature, not to stand
  in for it at runtime.
- Call an LLM at runtime only when code cannot produce the same output, and
  give every new runtime LLM call a one-line reason in the pull request body
  saying why code cannot do it.
- Example: the anti-slop checker is code (`server/anti-slop/`); only its
  optional rewrite pass calls a model, and never on client, PII or PHI text.

Public or client copy you write goes through `pnpm copy:check` (no em dashes
at all). Changes follow [Spec to Ship](docs/chibitek/spec-to-ship.md).

## LOCK 2026-10-24: Memory is Chibitek Nexus, PAW (Personal Artificial Workflows) or Omi only

Owner: Erick Grau. Atomic uses only the hosted Chibitek Nexus, the local PAW
workspace and Omi for memory. Never install, configure, recommend or
health-check any other memory system (an engine's own memory, the community
"Nexus Memory" plugin on a local Qdrant, mem0, Honcho and the like). See
`server/memory-policy.ts`; `server/memory-policy.test.ts` enforces it.

## Quality ratchets

`pnpm lint` counts oversized files, `any` types, lint suppressions and skipped
tests, and fails when any of them grows past the per-file baselines in
`scripts/ratchets/`. Do not edit a baseline to get the check green: fix the code,
or get reviewer sign-off for the exception. See CONTRIBUTING.md.
