# Shared deliverable links

One original under `~/workspace/Reports` or `~/workspace/Atomic` can be linked
from multiple authorized conversations. The owner can replace or clear those
roots in Settings, General. No folder is created by the setting itself.

## Boundaries and implementation

- `server/routes/message-file.ts`: extracted existing message-file route. The
  global authentication and conversation visibility checks still run first.
  Stored message provenance, user attachment rules, MIME limits, size ceiling,
  response headers and handle-based streaming remain unchanged.
- `server/shared-deliverables.ts`: owner-only Settings route and durable roots.
  Personal PAW (Personal Artificial Workflows) paths, Private Bot folders, restricted bot folders and inaccessible
  bot folders are excluded. Restricted or inaccessible rooms also exclude their
  configured folder, pinned folder and every task's pinned folder. Shared access
  cannot reach Atomic's internal data.
- `server/message-file.ts`: canonical roots and candidates, before/after-open
  containment and inode checks. Shared roots apply only to absolute links;
  relative links retain their conversation-relative meaning. A shared root
  cannot expand to the whole home workspace, including through a replaced symlink.
- `src/components/ChatMarkdown.tsx` and `AttachmentPreview.tsx`: desktop already
  posts the message ID and path to the authenticated endpoint before saving bytes.
- `ios/Sources/CompanionCore/Client.swift`: the paired client's existing
  `downloadFile` uses the same endpoint. No native code change is needed.

The new setting widens message downloads only. It grants no shell, browser,
computer or filesystem-tool permissions. Existing private-conversation access
to its own files is preserved; shared roots never grant that private access.

## Runnable checks

```sh
pnpm exec vitest run server/shared-deliverables.test.ts server/shared-deliverables.e2e.test.ts server/message-file.test.ts server/request-auth.test.ts server/bot-visibility.test.ts src/components/ChatMarkdown.test.ts
pnpm exec vitest run server/index.test.ts -t 'file linked|generated image|file preview|linked file|attachment.*download'
swift test --package-path ios --filter MessageAttachmentsTests
swift test --package-path ios --filter ShareClientTests
node --test electron/save-file.node-test.mjs
pnpm build
pnpm build:server
node scripts/smoke-packaged-server.mjs
pnpm lint
pnpm i18n:check
```

The end-to-end check launches an isolated repository fixture, creates two bot
conversations and a client-scoped pairing, and downloads identical bytes from
one original. It checks unlinked-file refusal, private custom-folder refusal,
visibility revocation, invalid pairing refusal and removing shared roots. It also
checks that a room with a retained restricted audience stays hidden and its files
cannot be downloaded through authored links in either visible conversation.
No live credentials, customer data, running Atomic instance or real phone is used.

Physical iPhone/iPad behavior, Windows filesystem behavior and manual Settings
keyboard/screen-reader interaction still need device checks. Full-suite results
and any base-commit failures are recorded in the PR; focused passes are not a
claim that the full repository suite is green. No merge or release is included.
