# Secure connection credential cards

Implemented on the secure-connection-prompt branch, October 28, 2026. This
record describes local verification, not an installed-app or production release.

## Behavior

`request_credential` accepts `credential_id: connectionSecret` plus a non-secret
`connection` with `name`, `url`, and `header`. Optional `prefix: "Bearer "` applies
that authentication scheme without asking the person to format the token.
There is no vendor allowlist. The destination must be HTTPS, with no userinfo,
query or fragment. Existing server addresses cannot be changed by the card.

The person reviews the address and field and types the password, token or API
key into the existing hidden input. The secret goes directly to the OS-encrypted
MCP store; ordinary configuration and the transcript contain no secret value.
The paired-phone path decrypts the existing request-bound HPKE envelope and uses
the same validated save. Saving resumes the original conversation. It does not
prove authentication; a subsequent read-only MCP call is required.

No clipboard access was added. No general secret-reading tool, website autofill
vault, plaintext fallback or arbitrary config-path writer was added. Existing
provider cards keep their fixed destinations. Managed policy, the bot's explicit
connection selection and the MCP definition scan are checked. Read-only automatic
approval is off for a new connection; saving a key grants no fleet-write approval.

## Runnable checks

Run from this worktree:

```sh
pnpm exec vitest run server/connection-credential.test.ts server/connection-credential.e2e.test.ts server/credential-request.test.ts server/phone-secret.test.ts server/mcp-probe.test.ts server/mcp-secrets.test.ts server/request-auth.test.ts src/components/SecretRequestCard.test.ts
pnpm build
pnpm lint
pnpm test
```

The server fixture uses its own temporary home, a fake engine and a stand-in for
Electron's private secure-store acknowledgement. It verifies card creation and
reuse, rejection of agent-submitted values, secure-store failure without plaintext
fallback, successful save/resume, rejection of repeated submissions, and redaction
from the transcript, configuration, public server listing and logs. It never uses
live service credentials. Phone tests verify decryption and request binding;
renderer tests check the destination, accessible hidden input and save control.

## Limits

No real Addigy key was provided or used. Physical iPhone entry and OS keychain
persistence have not been exercised for this new card in an installed build.
The native phone already treats the target as a string and renders its supplied
description; the new destination is included there for review.

The untouched base has tool-catalog test failures and file-size lint failures.
Keep these separate from the targeted tests when reviewing the change. Merge,
release, and distribution verification require the owner's separate approval.

## Verification results, October 28, 2026

- Focused suite: 96 passed across 8 files.
- Existing server credential routes: 8 passed (`server/index.test.ts -t credential`).
- Production build, including both TypeScript checks: passed.
- Packaged-server smoke: passed with no node_modules in reach; all 13 spawned
  proxy paths resolve and the packaged MCP proxy reaches the fixture API.
- Spec validation and diff whitespace checks: passed.
- Lint's code, copy and template checks pass. The remaining failure is the
  pre-existing `server/config.ts` file-size budget; reproduced on untouched base
  `3a08a745f`. This change also reduces several previously oversized files.
- The broad Vitest run was interrupted after nearly ten minutes while unrelated
  server tests continued. Completed failures were reproduced with the relevant
  suites on the untouched base: 17 tool-catalog failures and 14 failures across
  11 other suites, plus a script with no Vitest tests. This is not a clean full
  suite result or a claim that every uncompleted test would pass.
- Electron's Node suite: 500 passed, 11 cancelled, 3 skipped. The same cancellations
  reproduce on the base; the event loop exits while fixture promises are pending.
