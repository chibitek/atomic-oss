# Phone and computer connection-state isolation

User screenshots showed the This iPhone workspace displaying Lost the connection on the roster and a computer-unreachable message in chat. Work is tracked in Mochii a8cce42f-33c1-45a5-b30e-928c43e82805.

## Cause and change

The shared session stored a computer transport status as the status of either workspace. A phone guard on the composer did not protect the roster's shared status banner. Computer transport status is now stored separately; the phone workspace projects its own live status. Provider and local-runtime failures continue to use their existing error paths.

Remote stream callbacks now check both cancellation and the captured stream generation, including after awaited hydration, tailnet repair and notification work. They cannot apply a late event or status to another workspace. Phone mode also returns no computer outbox entries.

The root workspace picker held a separate selection flag. It now follows Session changes so a switch requested outside the picker cannot leave This iPhone labeling a computer workspace.

## Verification

The stale-status UI test failed on the original implementation at the roster warning assertion. With the fix, all eight phone-workspace UI cases passed with TEST SUCCEEDED, including the new stale-status test, local replies, persistent threads, model switching, the account picker and cancellation. Both final focused checks passed, including the external-switch test: nine unique UI cases have passed across the runs. Signed build 36 validation is in progress.

The test-only status injection and external-switch control require DEBUG and explicit preview launch arguments. They do not change the release UI or access real pairings.
