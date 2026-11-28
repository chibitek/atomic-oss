# iPhone workspace recovery

Build 35 report: the phone workspace failed to open while the phone was unlocked.

The main app's legacy Keychain lookup still derived the old OpenMausBot bundle identifier. The signed app only permits the current Atomic application group and shared group. A missing shared item fell through into an unauthorized group lookup, throwing before the phone workspace could publish. The configuration now uses the entitled Atomic application identifier. Credential storage and history formats are unchanged.

Regression: `node scripts/check-ios-keychain.mjs [signed.app]` fails on the previous source and passes on the corrected source. It checks the migration group against generated entitlements and optionally the signed artifact.

Local-model settings now describe this device's memory and explain why an active answer or download blocks another download. A simulator UI test checks that the first Download button is enabled and reachable without a computer; it does not download model weights.

Validation: the simulator Download test passed (1 test, 0 failures). Xcode 27.1 again stalled during result finalization after reporting the passing suite; the owned runner was interrupted. The disabled state in the user's screenshot was not reproduced. The prior-source entitlement regression fails as expected; current source passes. Copy checks pass.
