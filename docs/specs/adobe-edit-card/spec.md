<!-- spec-to-ship: spec -->
# Spec: Adobe edit card (Illustrator Beta MCP)

## Objective

Let a bot use Illustrator (Beta)'s local MCP server without any approval level being able to change a design file on its own. Every Illustrator tool that is not proven read-only waits for an "Adobe edit" card: the planned change and a before preview, Allow or Deny. After Allow, a second card shows the after preview with Keep or Revert. Preview images are shrunk before they reach a model. Approved by Erick on Nov 16, 2026 ("Adobe Phase 0: Yes"), from the plan in `/workspace/handoffs/ATOMIC-ADOBE-MCP-PLAN-2026-11-16.md` sections 1, 3 and 4.

## Tech stack

TypeScript on Node 24+ (server), React 19 (desktop card), Vitest 4. MCP Streamable HTTP. macOS `sips` for downscaling where available. No new dependencies.

## Commands

- `pnpm vitest run server/adobe-edit-gate.test.ts server/adobe-edit-proxy.test.ts server/adobe-edit-full-access.test.ts src/lib/card-answer.test.ts`
- `pnpm typecheck`
- `pnpm lint`
- `pnpm vitest run` (full suite)

## Project structure

- `shared/adobe-edit.ts`: card data shape, option labels, card tool names.
- `server/adobe-edit-gate.ts`: which servers are Adobe, which tools are proven read-only, preview image limits, working copies.
- `server/adobe-edit-proxy.ts`: the loopback proxy between the engine and Illustrator.
- `server/adobe-edit-wiring.ts`: swaps a turn's Illustrator entry for the proxy and raises the cards in the turn's thread.
- `server/adobe-image-downscale.ts`: `sips` downscaler on macOS.
- `server/peer-approval.ts`: `requestAdobeEditApproval` and `requestAdobeEditResult`.
- `server/index.ts`: capability kind `adobe`, route `/api/internal/adobe-gate`, mount at both turn sites.
- `src/components/AdobeEditPreview.tsx`, `ApprovalCard.tsx`, `PendingApproval.tsx`, `src/lib/card-answer.ts`: card rendering, Keep and Revert.

## Code style

House style: small focused modules, comments that say why, no approval-mode input to the gate decision. Example: `adobeCallNeedsCard(tool, annotations)` takes no mode.

## Testing strategy

Unit tests for the policy (server matching, tool classification, image sizes, working copies). Proxy tests against a stand-in Streamable HTTP server in JSON and SSE. An end-to-end test over real HTTP with Full access, `autoApply` and always-allow all on, proving the edit is held until the person answers and is never forwarded on Deny. All stand-ins are test doubles for the transport, not Adobe's real tool list.

## Boundaries

- **Always:** treat any tool not proven read-only as a write. Keep the Adobe key out of the engine's MCP config. Run the full suite before pushing.
- **Ask first:** org allowlist changes for localhost entries. The Illustrator slot UI. Promoting a working copy over an original file.
- **Never:** let Full access, GOD MODE, delegated grants or always-allow answer the Adobe card. Change `.github/workflows`. Merge, deploy or release without Erick.

## Success criteria

- An Illustrator write under Full access shows the Adobe edit card and does not reach Illustrator until Allow (end-to-end test).
- Deny, expiry and cancellation forward nothing (proxy tests).
- Images over 1024 px or 300 KB are downscaled or replaced by a note (gate and proxy tests).
- Typecheck, lint and the full suite are green.

## Open questions

- The real Illustrator (Beta) tool names and annotations: Phase 0 on the Ultra could not run because Illustrator (Beta) is not installed there. Erick installs it and copies the key; then the read-only list is checked against what Adobe ships.
- Whether Illustrator saves edits or leaves them unsaved, which decides whether Keep should offer "promote the copy over the original". Erick decides after Phase 0.
