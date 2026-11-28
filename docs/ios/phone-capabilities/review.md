<!-- spec-to-ship: review -->
# Review: iPhone public caption import candidate

## Summary

Root reviewed the new Swift extractor, review sheet, draft entry point and tests. This is a self-review, not an independent teammate review. Both teammate batches were interrupted without results.

## Correctness

Six isolated core checks pass. A simulator UI check proves unpaired entry and invalid URL feedback. Actual public captions are not guaranteed: the requested Short returned unavailable. This is an explicitly scoped captions-only candidate, not complete video extraction.

## Readability

Typed failures and small Foundation/SwiftUI implementation. Public parser behavior cites the desktop source; account and cloud provider code are unchanged.

## Architecture

CompanionCore handles transport/parsing; SwiftUI handles user review. Existing chat draft/send retains model selection and explicit send. No new dependency or runtime model call for extraction.

## Security

HTTPS host/path allowlists, no cookie/credential storage, no redirects, bounded streamed data. Caption text is identified as untrusted source material. Workspace/thread changes dismiss the sheet and prevent import into another conversation. No credentials were inspected or copied.

## Performance

Only explicit import initiates two bounded requests; no background polling. Watch page is capped at 4 MB, caption response at 2 MB, imported text at 24 KB. Large transcripts fail visibly rather than silently truncate.

## Findings

- FYI: follow-up scope remains audio/frame fallback; the example Short cannot currently be read by this native caption path.
- FYI: consumer subscription registration and the MiniCPM native runner remain incomplete and outside this captions-only merge.
- FYI: no physical-device or TestFlight verification of this candidate.

## Verdict

APPROVE

October 20: Erick explicitly requested merge commit and sync after receiving the captions-only scope and remaining gaps. Approval covers the caption increment only, not full feature completion or distribution. Refreshed core checks after merging current main: 634 tests, one skipped, zero failures. Changed history secret scan has no findings; whole-tree scan flags existing hashes, fixtures and vendor examples, with zero findings in changed files.
