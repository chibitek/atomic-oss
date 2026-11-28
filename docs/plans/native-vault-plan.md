<!-- spec-to-ship: plan -->
# Plan: native Atomic Vault

## Goal

Deliver the requested native Vault with working management and protected
bot use, tested without real credentials.

## Source spec

[Native Vault](native-vault-spec.md). User requested implementation on
2026-10-26. Publishing and real credential use remain separate actions.

## Dependency graph

Contracts and encrypted storage -> owner management -> trusted fill
executor -> bot tools and secure forms -> cross-device acceptance.

## Tasks

### Task 1: contracts and encrypted persistence

- Files: shared/vault.ts, server/vault/store.ts and tests.
- Acceptance: bounded inputs, redacted metadata, owner and bot isolation,
  authenticated encrypted persistence, no corruption-to-empty fallback.
- Verify: focused Vitest tests, typecheck, lint, full suite and build.

### Task 2: owner management

- Files: Vault settings, route module, secure key provisioning and wiring.
- Acceptance: add/edit/remove/search, accessible forms, hidden saved
  passwords and card numbers, honest locked/unavailable states.
- Verify: route tests and isolated renderer/server fixture.

### Task 3: trusted fill executor

- Files: isolated executor and browser authority integration.
- Acceptance: exact destination and frame binding, revocation, expiry,
  one-use approval, no secret output through any model observation path.
- Verify: adversarial isolated browser tests including redirects and replay.

### Task 4: bot and secure-form workflow

- Files: scoped tools, secure forms and documentation.
- Acceptance: bot selects opaque item IDs, obtains authorized fill status,
  handles missing/revoked items and never receives raw secrets.
- Verify: fake-engine workflow from request through resulting page state.

### Task 5: cross-device and parity checks

- Files: mobile management, import and verification recipes as required.
- Acceptance: supported device paths work; unsupported execution is shown
  honestly; all requested core workflows have independent evidence.
- Verify: full checks, isolated end-to-end evidence and five-axis review.

### Task 6: API keys a bot uses through Atomic (built 2026-11-12)

- Files: shared/vault.ts (the `apiKey` kind), server/vault/store.ts,
  server/vault/request.ts, server/drivers/agents-vault.ts, Settings form.
- Acceptance: an API key item names a header, optional text before the key and
  the HTTPS origins it may be sent to. A bot ticked under Allowed bots calls
  `vault_request`: with no arguments it lists the keys shared with it (never
  a value); with an item and a url, Atomic makes the request itself and adds
  the header. The key is absent from every result, scrubbed from text the
  service echoes back, never sent to an unlisted origin, and redirects are
  reported instead of followed. Files are saved under the data folder's
  `vault-downloads/<bot>` and kept seven days.
- Not covered: logins, cards and contacts are still not usable by bots
  (tasks 3 and 4). A key echoed back in an encoded form, or inside a file
  that is not text, is not scrubbed. External runtimes and Team Room turns
  do not get the tool. iPhone management is unchanged (task 5).
- Verify: `pnpm exec vitest run server/vault server/drivers`.

### Task 7: logins filled by Atomic in the built-in browser (built 2026-11-12)

- Files: server/vault/fill.ts, server/browser-runtime.ts (the one place every
  bot browser call passes), server/vault/store.ts, scripts/verify-vault-fill.ts.
- Acceptance: a bot ticked on a login calls the browser tool
  `vault_fill_login`. Atomic reads the page's address from the engine, checks
  the grant against it, finds the sign-in fields in the top document and
  types the username and password itself. It refuses a second password field
  (sign-up or change-password), a form that posts to another website, a
  framed form and any page that is not HTTPS on the login's website. A
  two-page sign-in is filled one step at a time.
- After a fill, for the life of that browser session: page JavaScript,
  copy and cut shortcuts and selectors that test a field's value are
  refused; the password is removed from every text result, plain,
  percent-encoded and form-encoded; a screenshot is withheld while the
  password is readable on the page and is never written to a path the bot
  chose; no transcript preview frame is taken. Session names (never
  passwords) are remembered on disk, so a browser that outlives an Atomic
  crash refuses everything except close.
- Atomic reads the page's fields itself before and after every bot call in
  that session. A password field on a filled website that holds anything
  but a filled password was edited, so Atomic empties it and the bot must
  fill again: an edited copy shown by the site's "Show password" button
  would otherwise pass every comparison. While the password is readable on
  the page, or the page cannot be checked, only looking and clicking work
  (no keys, typing or selectors that match on text). The password is removed
  before a long result is cut to size, and in its JSON and HTML forms. The
  cost: until the browser closes, a bot cannot type its own value into a
  password field on that website (a change-password form, for example).
- Not covered: cards and contacts. A bot's own shell on this computer, the
  Local VM, VPS, phone and host-computer tools do not pass through Atomic's
  server and are outside this guard (see Risks). A site that shows the
  password back in an encoded form is not caught. The fill does not press
  the sign-in button, handle one-time codes or pick between several saved
  logins for one site.
- Verify: `pnpm exec vitest run server/vault server/browser-runtime.test.ts`,
  and against the real engine `node scripts/verify-vault-fill.ts` with
  `OMB_VERIFY_BROWSER_BINARY` and `OMB_VERIFY_BROWSER_CHROME` set.

## Checkpoints

Erick requested that the eventual merge-commit-and-sync pass also include
`Dev_Erick-brain-dump-mic`, verified locally at
`529f482a4a60c3652d764bf7ee2970c38f83fc05`. Recheck its tests and the final
combined diff before merging. This adds brain-dump dictation to the merge
scope; it does not make the unfinished Vault ready to ship.

Record actual evidence after each task. Do not enable an unverified fill
path. Obtain permission only when a concrete push/release or live-account
acceptance action is ready for review.

## Risks

A full-access local engine can inspect same-user processes and files; a
redacted API is not a sandbox. Do not promise resistance to that threat
without an execution boundary. Browser screenshots and DOM reads can
expose filled values. Navigation, cancellation and ambiguous submission
must fail closed. Existing work in other branches must remain untouched.
