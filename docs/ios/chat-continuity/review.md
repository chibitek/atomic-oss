<!-- spec-to-ship: review -->
# Review: standalone chat continuity

## Summary

Owner review of the storage, view integration and regression checks. This is
not a claim of independent teammate review. Core suite: 601 passed. Signed
archive build 27 and strict signature verification passed. Final LocalChatUITests: 12 passed, zero failures.

## Correctness

Core checks round-trip the conversation, unsent draft and model through a new
store instance; a different key returns empty. Corrupt data throws and remains
unchanged. The view disables writing and sending until a successful load.
New conversation persists the cleared state. A pending request is cancelled
before disconnect; existing generation guards reject stale replies.

## Readability

No findings. State ownership remains explicit in the primary phone root.
Storage errors are separate from provider errors so one cannot hide the other.

## Architecture

Reuses LocalChatLog, standard JSON encoding and native atomic file protection.
No dependency, new runtime model call or credential-storage implementation.
The duplicate pairing-screen cloud view was removed to prevent separate owners
from overwriting the same file. The workspace bar already returns to phone chat.

## Security

History uses a separate file from local-only chat. The account key is never
encoded in that file. A domain-separated SHA256 scope prevents restoring another
key's history. The send path rechecks the scope against the current saved key.
A read failure preserves the file and blocks editing/sending. Disconnect removes
history before removing the key. Test transport is isolated from account writes
and paid requests; debug-only fixtures use their own temporary file.

## Performance

FYI: the single current conversation is written atomically on changes, including
draft edits. This follows the existing small-chat storage pattern. A larger
multi-conversation library should move writes off the main actor. No additional
network request is introduced by persistence.

## Findings

- Required (resolved): prevent a second legacy cloud view from owning the same file.
- Required (resolved): preserve unreadable files and disable sending until loaded.
- Required (resolved): recheck the account scope immediately before sending.
- Required (resolved): final UI run passed, including damaged-history protection.
- FYI: changing account keys starts empty; the account sheet discloses this.
- FYI: live personal Ollama sending remains a separate open acceptance task.

## Verdict

APPROVE for the authorized internal TestFlight stage. Personal-account and physical-device acceptance remain outside this verification.
