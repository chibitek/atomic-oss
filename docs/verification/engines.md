# Engines and Doctor

## Sub-features

- Confirm the endpoint identifies itself as OpenMausBot.
- List configured provider instances without exposing executable paths.
- Distinguish available and unavailable engines.
- Add named Claude accounts and select them independently for bots.

## User path

Open a bot's model picker or Settings → Engines.

## Driving it

```sh
pnpm control:omb doctor --url http://127.0.0.1:PORT
pnpm control:omb models --url http://127.0.0.1:PORT
```

`doctor.ok` is true only when the endpoint is OpenMausBot and at least one
engine is available. The isolated fixture should expose `claude`.

## Named Claude accounts

Run the offline API fixture and driver regressions:

```sh
pnpm exec vitest run server/claude-account-api.test.ts server/claude-accounts.test.ts server/drivers/claude-accounts.test.ts
```

The API fixture launches its own disposable server and synthetic CLI. It checks
account creation, isolated directories, safe auth-status metadata, persistence,
directory/history guards, removal, malformed-account repair, and admin-only
mutations. Updating an idle sibling must preserve the busy bot's process and
subsequent events. No real provider login is required.

For a renderer check, open the isolated launcher's app in a browser, dismiss
onboarding, and go to **Settings → Engines**. Add Work and Personal, inspect
their distinct sign-in commands, and select one account per bot from the model
picker's single Claude entry and nested Account dropdown. Choose a model to
save the selection. Reload and revisit both bots. Confirm the account labels persist,
including at narrow window widths. Use synthetic accounts only; this does not
prove real OAuth login or native Windows execution.

## Meta Muse Code

```sh
pnpm exec vitest run server/drivers/muse-code.test.ts server/drivers/muse-code-login.test.ts
```

The sign-in tests run a stand-in `muse` that prints Meta's device prompt and saves (or refuses) a
sign-in where the real CLI does. Nothing reaches Meta.

The driver's end-to-end test runs the real Muse Code CLI on its built-in offline `echo` provider:
no account, no network, no usage. Install the CLI into a scratch folder with Meta's own installer
and point the test at it:

```sh
MUSE_INSTALL_DIR="$PWD/.muse-test" MUSE_NO_MODIFY_PATH=1 bash -c "$(curl -fsSL https://dev.meta.ai/install.sh)"
MUSE_CODE_CLI="$PWD/.muse-test/muse" pnpm exec vitest run server/drivers/muse-code.test.ts
```

It checks that an installed, signed-out CLI reads as installed and signed out, runs a turn over
MSP, sends the bot's instructions once, and resumes the session on a fresh instance. A real
Meta sign-in and a Muse Wonder turn need a Meta account with a Muse Code plan and are checked by
hand: Settings > AI & accounts > Subscriptions > Meta Muse Code > Sign in with Meta.

## Gotchas

- Doctor proves server/engine readiness, not authentication against a real
  provider.
- Model-picker rendering is Electron UI and remains outside this first map.
