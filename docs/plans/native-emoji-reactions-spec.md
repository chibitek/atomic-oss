# Native emoji reactions

Erick requested OS-rendered reactions like the pictured quick reaction bar, a full emoji picker, press-and-hold skin tones, and the same behavior on iPhone and iPad.

## Implementation

- Reuse the existing message reaction API, database persistence and change events in direct and room chats.
- Preserve complete Unicode sequences rather than truncating to eight UTF-16 code units. Validate against the shared Unicode 18 catalog and attribute human reactions on the server.
- Quick reactions, searchable categories, tone variants by hold/context menu/keyboard, native OS emoji fonts. Linux uses an installed color emoji font; unsupported glyphs depend on OS/font updates.
- iPhone/iPad use the identical bundled catalog, a compact horizontal popover for hold-to-select tones, and the same quick bar. The message action menu has one React entry instead of five emoji rows; it opens the quick bar on demand rather than leaving a toolbar under every bubble. Paired reactions use the existing API; phone-local reactions persist inside the existing account-scoped workspace.
- No image generation, runtime LLM, external emoji images, or runtime catalog downloads.

## Verification

Run `pnpm exec vitest run shared/emoji.test.ts server/message-reactions.test.ts`, `node --experimental-strip-types scripts/verify-emoji-picker.mjs`, `swift test --package-path ios --filter EmojiCatalogTests`, lint, typecheck/build and the iOS simulator build. Catalog parity is tested. Physical Windows/Linux/iPhone display behavior and signed distribution require platform checks; a Mac browser pass alone does not prove those.

The canonical isolated renderer fixture covers tap, hold without unintended reaction, tone selection, full family sequences and keyboard/focus restoration. Server tests cover validation, persistence/reload, removal and server-selected identity. Swift tests cover catalog parity of count/variants and durable private phone reactions.

Regenerate data with `node scripts/generate-emoji-catalog.mjs`; Unicode terms are bundled alongside both copies. Secure Vault filling remains a separate unfinished objective.

## iOS layout correction

After Erick reported the tall menu, replaced five emoji action rows with one React action. The quick row appears on demand, and holding an emoji opens a compact horizontal tone popover. `EmojiReactionsUITests.testCompactReactionAndSkinTonePopovers` passed on an isolated iPhone Duo simulator: action-menu rows, horizontal reaction/tone geometry, long press and saved tone selection. Both screenshot attachments were inspected. Physical iPhone/iPad and TestFlight delivery remain separate.

## iOS composer sheet

The composer More action opens a native sheet at 50% height. Swiping upward expands to the large detent before scrolling its grouped actions. All prior actions and availability checks remain; opening a secondary destination waits for sheet dismissal. No new runtime AI calls.

The simulator build and `ComposerActionsUITests.testHalfSheetExpandsAndHandsOffToThreads` passed, covering the opening height, expansion and Threads handoff. The Swift suite ran 687 tests with one skipped and no failures. Simulator captures are cropped, so physical-device visual acceptance remains open. Erick approved merge commit and branch sync after viewing the captures on 2026-10-26; distribution is separate.
