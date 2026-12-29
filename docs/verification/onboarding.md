# Welcome flow and guided tour

## First-run permission choice

The desktop app starts in GOD MODE (bypass permissions), so the setup wizard
lists it first and shows it chosen; Auto and Manual follow. Turning it on
again after it was off goes through the existing native
workspace confirmation and applies to current and future bots and threads.
Cancelling that confirmation does not complete the setup step. An existing
workspace grant is recognized without asking for it again.

Manual and Auto are saved as new-bot defaults and applied to Chibi and its
current thread. Starter bots preserve that saved preference. Ordinary
creation APIs, organization policy and protected approval paths stay in
force. The shared execution instructions tell bots to follow the effective
permission level without repeating routine approval requests.

Focused checks: `src/lib/setup-access.test.ts`,
`src/lib/setup-wizard.test.ts`, `src/lib/bot-roles.test.ts`, and
`server/system-prompt.test.ts`. The native grant itself is covered by
[Full Access workflows](full-access.md).

Launch the isolated full-app fixture following [Chat UI](chat-ui.md):

```sh
node --experimental-strip-types scripts/control-omb.ts ui launch
```

In a second terminal, pass its exact printed handle:

```sh
node --experimental-strip-types scripts/verify-onboarding-ui.ts /tmp/openmausbot-verify-data-XXXXXX/ui.json
```

Use a fresh fixture. The recipe clears only its browser storage, then enables
first-run onboarding through the fixture-only `?onboarding=1` entry. It uses
the real renderer and fake-engine server. No provider login, real phone
pairing, native permissions or user workspace is involved.

The first window is the setup wizard (0.1.121). The recipe asserts: the name
is saved and the Chibitek question asked; Chibitek staff see their company
plans first with who to ask; picks are saved; the fixture's Claude engine gets
one connect screen and a green check only after the real test; Atomic Engine
shows as optional; Finish later saves the place, comes back as the
"Finish setting up Atomic" card after a reload, and resumes on that screen;
skips are recorded; "You're all set" names the connected engine; finishing
saves version 2 and hands over to the guided tour; every tour step;
Settings → Setup lists the skipped steps and Continue reopens the wizard on
one; Finish later while the save is pending still closes; and the legacy
replay with a failed-save retry. Screenshots are retained in
`.omb-scratch/verify-evidence/onboarding/` with a PASS line for each workflow.

Not covered by this browser fixture, and covered by unit tests instead:
installs and sign-ins (`server/routes/setup.test.ts`,
`server/vendor-install.test.ts`, `server/cli-login.test.ts`,
`server/app-installers.test.ts`, `server/node-runtime.test.ts`,
`server/engine-install.test.ts`), every screen's states
(`src/components/setup/setup-steps.test.ts`), the step logic
(`src/lib/setup-wizard.test.ts`), the gate (`src/components/onboarding/WelcomeGate.test.ts`), What's new
on a first install (`src/components/WhatsNewDialog.test.ts`) and the tour with no engine
(`src/lib/guided-tour.test.ts`). Permissions, the iPhone and What's new need the
Electron bridge, so a browser fixture cannot reach them; the PR's tester
script covers them on a real Mac.

Last run (Oct 1 2026, setup-wizard branch): all eight PASS lines.

Stop the launcher with Ctrl-C; it owns and removes only its disposable home.

## Organisation row, hosted beats and member note (Sep 23 2026)

What each first-run surface depends on, and how it was checked:

| Who opens the app | What they get | Checked by |
|---|---|---|
| Desktop app, own server (full bridge, `remoteClient` present) | The same flow as before, decided without a new request | `src/components/onboarding/WelcomeGate.test.ts`; `HelloBeat`/`EnginesBeat` HTML compared byte for byte with main (no bridge) |
| Hosted workspace opened inside the desktop app (reduced bridge, no `remoteClient`) | Treated like a browser: the server is asked | `src/components/onboarding/WelcomeGate.test.ts` |
| Packaged desktop with the organisation bridge | An optional "Using OpenMausBot at work?" row on the engines beat; a signed-in Company engine counts as ready | `src/components/onboarding/beats/OrganisationRow.test.ts`, `src/components/onboarding/beats/EnginesBeat.test.ts` (fake bridge) |
| Browser, admin of a hosted workspace | Greeting (no inputs) and the bot beat only | `src/components/onboarding/WelcomeGate.test.ts`, `src/components/onboarding/beats/HelloBeat.test.ts`, `src/lib/onboarding.test.ts` |
| Browser, hosted member (no admin scope) | No welcome flow; one dismissible note kept in browser storage; no first-conversation spotlights | `src/components/onboarding/WelcomeGate.test.ts`, `src/components/onboarding/FirstConversationTour.test.ts` |
| Browser, client-scope session on a server that is not hosted | Nothing new: the flow does not open itself (it could not be saved); Settings replay and spotlights as before | `src/components/onboarding/WelcomeGate.test.ts`, `src/lib/onboarding.test.ts` |

`GET /api/auth/session` adds `hosted: true` for a session on a hosted
workspace and is otherwise unchanged (`server/hosted-access.test.ts`,
`server/email-signin.test.ts`).

On a fresh `ui launch` fixture, the recipe above still passed end to end
through the new session check. In the same fixture browser, a client-scope
paired session with the server's onboarding record reset got no welcome flow.
That run also showed the member note, which review then limited to hosted
workspaces (the fixture is not hosted). The hosted-only rule is covered by the
tests above, not by a rerun. In that run, "Got it" made no `/api/config`
write, and the note stayed away after a reload. The engines beat was mounted from the Vite preview with a fake
`window.ogb.organization` injected before mount; it showed the row signed out,
then connecting with the code, then connected. `begin` ran once, with the
default Admin. Screenshots are in `.omb-scratch/verify-evidence/onboarding/`.

Not covered here: the real Electron preload bridge and a real Admin enrolment
(see [organisation connection](organization-settings.md), not rerun for this
change), and a real hosted tenant's browser. The hosted beat set was rendered
from a temporary preview entry, not reached through a hosted sign-in.
