# TestFlight and App Store release

The app is native Swift and uses XcodeGen; EAS commands do not apply.

## One-time Apple setup

1. Enrol in the Apple Developer Program.
2. Register the bundle IDs `com.openmausbot.app`, `com.openmausbot.app.widgets`, and `com.openmausbot.app.share` (or change them in `project.yml` before the first upload).
3. Register the App Group `group.com.openmausbot.shared`. Enable App Groups and Keychain Sharing for the app and Share extension identifiers, then add the group to both. Keep the app's legacy `$(AppIdentifierPrefix)com.openmausbot.app` Keychain group during upgrades so existing pairings can migrate safely.
4. Create the matching app in App Store Connect with the name **OpenMaus Mobile**, primary category **Productivity**, and a unique SKU.
5. Create or select Apple Distribution certificates and App Store provisioning profiles for the containing app and both extensions.
6. Add the review contact details in App Store Connect; do not commit private contact data or App Store Connect keys.

## Before every upload

1. Run `swift test` from `ios/` and the repository test suite.
2. Generate the Xcode project with `xcodegen generate` from `ios/`.
3. Supply the trusted team through `APPLE_TEAM_ID` in the build environment, then pass `DEVELOPMENT_TEAM="${APPLE_TEAM_ID:?Set APPLE_TEAM_ID}"` to `xcodebuild archive`. The generated project intentionally has no team ID. The same override applies to signed device tests and all extensions. Export uses the team from the archive; do not add identifiers to `project.yml` or `ExportOptions.plist`.
4. Increment `CURRENT_PROJECT_VERSION` for every upload. Update `MARKETING_VERSION` only for a new App Store version.
5. Archive a generic iOS device build and validate it in Xcode Organizer.
6. Upload to App Store Connect and distribute to internal TestFlight testers first.
7. Complete a real-iPhone pass for pairing, Bonjour permission, Keychain restore and upgrade migration, Tailscale, optional hosted HTTPS, approvals, secure credential entry through Apple Passwords and by paste, background/foreground reconciliation, sign-out/revocation, transcript sharing, and Share-sheet delivery of text, a link, an image, and a document. Repeat Share-sheet delivery after force-quitting the containing app.
8. After internal testing, submit to an external TestFlight group before App Review.

## App Store Connect

- Copy the localized metadata from `en-US/`, except release notes.
- Release notes have one source: `src/lib/release-notes.json`. The iOS build
  selects the entry matching `package.json` and bundles it as
  `AtomicReleaseNotes.json`. The same build step emits `release_notes.txt`
  inside the app bundle for TestFlight's What to Test field. Do not maintain
  separate iOS notes or copy the old `en-US/release_notes.txt`.
- To prepare the identical text without building, run
  `python3 scripts/ios-release-notes.py ios/AppStore/generated` from the repo
  root. Copy `ios/AppStore/generated/release_notes.txt` to TestFlight and verify
  that Apple's saved text matches. Generation fails for missing or empty notes.
- The phone sheet displays the installed iOS version and build, with the Atomic
  release version beneath it. Both the sheet and TestFlight text describe that
  same bundled release; changing the desktop source after an archive does not
  change the archive's notes.
- Use `privacy-answers.md` and verify it still matches the binary.
- Use `review-notes.md`, adding a real review contact in App Store Connect.
- Support URL: `https://github.com/milind-soni/OpenMausBot/issues`
- Privacy policy URL: `https://github.com/milind-soni/OpenMausBot/blob/main/docs/ios-privacy.md`
- Choose manual release for 1.0; enable a phased release after the first production build is stable.

The unsigned simulator CI proves compilation, not distribution signing. A TestFlight upload cannot be automated until the Apple team, App Store Connect record, and protected signing/API-key secrets exist.

## Automated upload authentication

Use the existing App Store Connect release key when exporting with `xcodebuild`.
Pass `-authenticationKeyPath`, `-authenticationKeyID`, and
`-authenticationKeyIssuerID` from the release environment together with
`-allowProvisioningUpdates`. Never print or commit the key. An interactive Xcode
account error does not establish that API-key authentication is unavailable;
verify the existing key against the intended app before requesting another login.

## Verify internal TestFlight access

With the protected release environment loaded, run from the repository root:

```sh
node scripts/verify-testflight.mjs "$BUILD_ID" "$BUNDLE_ID" 'Chibitek Internal'
node --test scripts/verify-testflight.test.mjs
```

The read-only check exits successfully only for the requested app and build,
completed processing, active internal testing, and an explicit relationship to
the named internal group. Save its JSON output with the release evidence.

Read group membership using `GET /v1/builds/{id}?include=betaGroups`, documented
in [Read build information](https://developer.apple.com/documentation/appstoreconnectapi/get-v1-builds-_id_).
Do not use `GET /v1/builds/{id}/betaGroups`; the build response exposes a
relationship link, not that related-resource read route. An empty group-side
build list alone does not disprove membership for a group with access to all
builds. Verify the build's relationship before attempting an assignment.

The checker keeps credentials off command arguments, refuses redirects, bounds
each request, and retries temporary server and transport failures. Authorization
errors stop immediately. This handles verification failures on our side; it does
not establish that Apple's service is free of outages. TestFlight access does
not prove installation or feature acceptance on a physical device.
