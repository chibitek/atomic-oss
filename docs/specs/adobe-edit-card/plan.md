<!-- spec-to-ship: plan -->
# Plan: Adobe edit card

## Goal

Gate every Illustrator (Beta) MCP write behind a card no approval level can answer, with before and after previews, on a working copy where the call names a file.

## Source spec

[docs/specs/adobe-edit-card/spec.md](spec.md), approved by Erick on Nov 16, 2026 through Chief of Staff.

## Dependency graph

Task 1 (policy) comes first. Task 2 (proxy) uses it. Task 3 (wiring and cards) uses both. Task 4 (desktop card) needs the card data from Task 3.

## Tasks

### Task 1: Gate policy

Verify: `pnpm vitest run server/adobe-edit-gate.test.ts` passes.

Acceptance criteria: an unannotated tool or a write-verb name needs the card. Oversized images are shrunk or replaced. A document path is pointed at a copy and the original is untouched.

### Task 2: Loopback proxy

Verify: `pnpm vitest run server/adobe-edit-proxy.test.ts` passes.

Acceptance criteria: Deny forwards nothing. Allow runs the call and raises Keep or Revert. JSON and SSE answers both work. The engine's bearer never reaches Illustrator.

### Task 3: Wiring, capability and cards

Verify: `pnpm vitest run server/adobe-edit-full-access.test.ts` passes and `pnpm typecheck` is clean.

Acceptance criteria: with Full access, autoApply and always-allow on, the edit waits for the card over real HTTP. SSE or command entries under the reserved name are not mounted ungated.

### Task 4: Desktop card

Verify: `pnpm vitest run src/lib/card-answer.test.ts` passes and the card renders in the dev build (screenshots in the PR).

Acceptance criteria: the card shows the planned change, the before image and, on the result card, the after image. Keep allows and Revert refuses.

## Checkpoints

- After Task 3: full suite, typecheck and lint green.
- Before merge: Erick's own OK. No deploy or release in this PR.

## Risks

- Beta drift: Adobe may rename tools or the port. Mitigation: unknown tools need the card.
- Double prompt: in Ask or Auto modes the engine's own prompt can appear before the Adobe card. Accepted for now; noted in the PR.
- Unsaved edits: Revert asks the bot to undo in Illustrator when no working copy was made.
