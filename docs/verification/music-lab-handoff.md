# Music Lab native handoff

Music Lab connects to the existing built-in Chibi using a revocable connected-assistant grant. This does not share Atomic's Stiki credentials, introduce a bot protocol, or allow the client to answer approvals.

The native request is `chibi://music-lab/connect?port=<loopback-port>&nonce=<64-hex-characters>`. Atomic waits for its local server, requires a valid Stiki session, displays a native confirmation, rechecks the signed-in identity and local workspace, and creates a `Music Lab` grant through the existing owner-authorized assistants endpoint. It sends that grant only to the nonce-bound localhost receiver. Before delivery it rechecks identity and workspace again. Failed delivery or a changed context revokes the issued grant through the pinned issuing server and owner headers. The consent dialog explicitly discloses the general connected-assistant access to team discovery, conversations, images, messaging, routines and configured AI models; access is not limited to Chibi. Music Lab persists it using macOS safeStorage. Settings > Connected assistants exposes Music Lab's Disconnect control.

Remote Atomic environments cannot grant access to the local workspace through this handoff. No web page Origin is accepted by the Music Lab receiver. The one-time nonce is not an account credential. A fresh handoff requires owner confirmation; subsequent app launches use the saved revocable grant.

## Isolated checks

- `node --test electron/music-lab-handoff.node-test.mjs electron/stiki-signin-main.node-test.mjs`
- `pnpm exec vitest run server/connected-assistants.test.ts server/request-auth.test.ts server/connected-assistants.e2e.test.ts`
- `pnpm typecheck`
- `pnpm exec vite build`
- `pnpm check:ratchets`

Native handoff tests use disposable localhost receivers and grant fixtures. They check invalid links, sign-out, cancellation, account switches during confirmation, and failed-delivery revocation. Existing assistant tests exercise the actual isolated server and its access restrictions. No live user workspace is mutated by these tests.

## Pending live acceptance

After an approved Atomic update, connect the Music Lab build, verify a real Chibi reply, page context, persisted conversation after relaunch, Nexus recall/write-back through Chibi, and revocation. Passing fixture tests does not complete those checks.
