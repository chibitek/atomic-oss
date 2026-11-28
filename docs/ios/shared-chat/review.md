<!-- spec-to-ship: review -->
# Review: consistent iOS chat and quiet activity

## Summary

Owner review of the actual diff. Interrupted Claude assignments supplied no independent review evidence. All 604 core tests and 15 selected UI checks passed. Standalone and remote screenshots were inspected.

## Correctness

Core preference tests preserve approval, credential and user-facing text cards when activity is hidden. The same preference now gates live reasoning. Existing explicit preferences remain. UI persistence checks use the native switch inside its accessible row. Secondary local-chat entry points retain Back navigation.

## Readability

Presentation names describe their use. Provider/account actions remain near their view state. Existing send/cancel and storage paths are retained.

## Architecture

Reuses TextBubble, the native dictation engine, layout constants, glass styling and existing AppStorage preference. No dependency or runtime model call was added. Controls absent from standalone capabilities are not presented as working actions.

## Security

A local message adapter contains only role, id, text and timestamp. Standalone text does not invoke remote attachment-marker parsing. Provider endpoints, redirect refusal, Keychain and cloud history ownership are unchanged. Dictation stops on disappearance, account presentation, interruption, generation and conversation reset.

## Performance

Lazy transcripts remain. No added network requests. The shared header and composer replace separate presentation rather than creating a second chat state owner.

## Findings

- Required (resolved): activity preference must also hide streamed reasoning.
- Required (resolved): secondary local-chat routes need Back navigation.
- Required (resolved): unobstructed activity screenshots show wrapped text without capsule clipping; hidden activity also hides reasoning.
- FYI: the new remote fixture test uses the existing one-relaunch recovery when Xcode initially opens an app without its preview workspace. Assertions remain mandatory.
- FYI: simulated provider responses do not prove live personal-account behavior or physical microphone acceptance.

## Verdict

APPROVE for authorized internal TestFlight delivery. Physical-device and personal-account acceptance remain separate.
