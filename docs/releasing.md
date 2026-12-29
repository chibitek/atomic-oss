# Releasing

For a normal release, run **Actions → Prepare next release → Run workflow** and
choose a patch, minor, or custom version. It opens a tiny version-bump PR;
merging that PR automatically starts **Release** and assembles a draft from the
exact merge commit. Review and publish the draft when it is ready.

The existing **Actions → Release → Run workflow** button remains available for
reruns and recovery. It
builds macOS (arm64 + x64, signed, notarized, stapled), Windows, and Ubuntu
from a single pinned commit, verifies every artifact the way a user would
receive it, and assembles the draft in
[chibitek/atomic releases](https://github.com/chibitek/atomic/releases).
That is the only GitHub release target. The workflow authenticates with its
scoped `GITHUB_TOKEN` (`contents: write` on the assemble job only); no personal
access token is used, and nothing is mirrored to any upstream repository.

Tick **publish** to publish and verify the release; leave it unticked to review
the draft and publish it from GitHub's UI.

The workflow refuses to overwrite an already-published version. Manual Release
runs still require `package.json`'s version to be bumped on the selected ref.
A release is rejected if any installer, stable download
name, updater feed, blockmap, size, or digest is absent or inconsistent.

GitHub generates the release body from pull requests since the previous tag.
Configure the optional Vercel hook below to rebuild the docs immediately after
publication.

## The gate a release needs

GitHub Actions is off for this organization, so no check runs by itself.
Before a release, run the whole gate on the commit you are about to publish:

```sh
pnpm gate
```

It runs typecheck, lint, the locale and contrast checks, the renderer build,
the Electron tests and the unit suite (about 45 minutes, one file at a time)
on a clean working tree, and stops at the first failure. When every check
passes it writes a record named after the commit into this clone's shared git
folder. `pnpm release:mac` refuses to publish a commit that has no such
record; a dry run only warns. The record is local to the clone, so run the
gate on the computer that releases. `pnpm gate --list` prints the checks.

Node is pinned: `.nvmrc` names the major version and `.npmrc` makes pnpm
refuse an older one, because the suites give false failures under Node 22.

## Updater feed

`app-update.yml` is baked into every packaged desktop app from the `publish`
block in `electron-builder.yml`: a generic provider pointing at Chibitek's
`atomic-updates` Supabase Storage feed (see [docs/chibitek](chibitek/README.md)).
The release workflow and `package-win.yml` fail any build whose
`app-update.yml` is not that feed or mentions upstream release hosting
(`milind-soni`, `openmausbot-releases`, `owner:`/`repo:`), and
`electron/update-feed.node-test.mjs` enforces the same on the builder config.

The npm package is published separately and its versioned `.tgz` is attached
to the release. It is not a desktop updater artifact.

## Why the gates exist

Each verification step in `release.yml` maps to a real incident from the
hand-cut releases (0.1.15–0.1.25): stale build output breaking the code
signature, a bare import killing the packaged server on launch while every
check stayed green, helper paths resolving outside the app after bundling,
stapling silently invalidating every published hash, and a finished release
sitting invisible as a draft. Don't remove a gate without reading the comment
above it.

## Bundled browser gates

Desktop builds also stage a pinned engine and Chromium Headless Shell before
packaging. Pre-signing checks validate complete resources and upstream hashes;
native browser smoke tests and macOS signature checks run on the packaged
output. See [browser packaging](browser-packaging.md) for update ownership,
license provenance and Linux sandbox constraints. Missing browser resources
must fail the build, not ship an installer that downloads them on first use.

## One-time setup: release secrets

Set these in **chibitek/atomic → Settings → Secrets and variables → Actions**.

The **Prepare next release** workflow also needs
**Settings → Actions → General → Workflow permissions → Allow GitHub Actions
to create and approve pull requests** enabled. The workflow only creates the
version PR; it never approves or merges it.

### 1. `MAC_CERT_P12_BASE64` + `MAC_CERT_PASSWORD`

The Developer ID Application certificate, exported from the Mac that
currently signs releases. Atomic is always signed by Erick Grau's team,
DF9FB764AR; set `APPLE_TEAM_ID=DF9FB764AR` for `pnpm release:mac`. The
installer PKGs use "Developer ID Installer: Erick Grau (DF9FB764AR)".

```sh
# Keychain Access → My Certificates → "Developer ID Application: Erick Grau
# (DF9FB764AR)" → right-click → Export… → .p12 with a strong password, then:
base64 -i DeveloperID.p12 | pbcopy   # → MAC_CERT_P12_BASE64
# the export password             → MAC_CERT_PASSWORD
```

### 2. `APPLE_API_KEY_P8_BASE64` + `APPLE_API_KEY_ID` + `APPLE_API_ISSUER_ID`

An App Store Connect API key for notarization (better than an app-specific
password for CI — revocable, scoped, no 2FA dance):

1. [App Store Connect → Users and Access → Integrations → App Store Connect API](https://appstoreconnect.apple.com/access/integrations/api)
2. Generate a **Team Key** with the **Developer** role
3. Download the `.p8` (one chance only), note the Key ID and Issuer ID

```sh
base64 -i AuthKey_XXXXXXXX.p8 | pbcopy   # → APPLE_API_KEY_P8_BASE64
```

### 3. No personal access token

The release uses the workflow's `GITHUB_TOKEN` only. The former `RELEASES_PAT`
(inherited from upstream, used solely to write an upstream mirror Chibitek does
not own) is no longer referenced and should be deleted from repo secrets.

### 4. Optional `DOCS_DEPLOY_HOOK_URL`

In Vercel, open the docs project and create a **Deploy Hook** for its production
branch. Store that private URL as the `DOCS_DEPLOY_HOOK_URL` repository secret.
Publishing a release then requests a fresh docs deployment so the generated
changelog appears immediately. Do not put the hook URL in source control.

### Local fallback

The hand-cut path still works when Actions is down or a release needs
surgery: `pnpm package:mac`, gate with `codesign --verify --deep --strict`,
notarize with the local keychain profile (`xcrun notarytool submit …
--keychain-profile AC_PASSWORD`), staple, re-zip, regenerate blockmaps and
`node scripts/regenerate-mac-feed.mjs`, upload the complete asset set to the
chibitek/atomic release, publish it, and always verify the published bytes against the published feed
by downloading them back.

## Linux package signatures

`pnpm release:linux` signs each Linux package with minisign before upload. The key comes from 1Password; see [Linux release signatures](linux-release-signature.md).
