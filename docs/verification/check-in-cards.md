# Primary Bot check-in cards

The check-in is a text message with an optional `checkIn` payload. Older clients retain a short plain-text fallback. Desktop and iOS render three cards, with Show more for remaining items. Open uses a structured bot/thread target; Dismiss hides a card in the current view.

## Selection and recovery

- Approvals, questions, finished reports and owned PAW (Personal Artificial Workflows) reviews remain eligible.
- Chibi's failed work, Team incidents and Primary Bot sweeps do not become personal check-ins.
- Other unfinished work requires two recorded retry failures. A sweep, a retry request still running, or a repeated failure callback does not count as another failed retry.
- A failed conversation is not also advertised as a finished unread report.
- An unresolved failure episode keeps its delivery identity through retries. Delivery receipts survive snapshot gaps and restarts. A successful turn resets retry bookkeeping.
- Quiet hours still hold delivery; hidden and personal bots retain existing isolation.

## Runnable checks

```sh
pnpm exec vitest run server/primary-bot.test.ts server/primary-bot.e2e.test.ts
OMB_UI_E2E=1 pnpm exec vitest run scripts/testing/checkin-cards-ui.e2e.test.ts
swift test --package-path ios
```

Generate `ios/Atomic.xcodeproj` with XcodeGen. On a disposable simulator, run these `AtomicUITests/ThreadNavigationUITests` cases:

- `testCheckInCardsFitAndOpenTheirThread`: default text, three visible items, minimum 44-point buttons, Show more, Dismiss and opening another bot's actual conversation.
- `testCheckInOpensSameBotThread`: opening another thread on the same bot.

The iOS fixture uses `-store-preview -threads-preview -checkin-preview` and bundled fictional conversations. It never connects to a user's computer. The desktop interaction check mounts the real card in the isolated renderer; the server integration check verifies the generated payload and target IDs.

## Evidence

Verified locally on 2026-10-21 using an iPhone Duo simulator with iOS 27.1. This is simulator acceptance, not an installed-device or release claim.

![Check-in at default text size](assets/check-in-cards/iphone.png)
