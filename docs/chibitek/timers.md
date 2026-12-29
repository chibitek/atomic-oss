# Timers, alarms and reminders

Ask in plain words, typed or dictated, in any one-to-one chat with a bot, or
spoken in Atomic Live. Atomic answers by itself: rules read the request
(`shared/timer-commands.ts`), so there is no model call, no approval and no cost.

| Say | What happens |
|---|---|
| "Set a timer for 11 minutes" | A timer. Name it: "set a pasta timer for 8 minutes" |
| "Wake me up at 7 am", "set an alarm for Friday at 6 am" | An alarm |
| "How long is left?" | Every running timer and alarm |
| "Cancel the pasta timer", "cancel all timers" | Cancels |
| "Stop", "snooze", "snooze for 5 minutes" | While something rings |
| "Remind me to call Sam at 3" | A reminder in Apple Reminders |

The whole request has to be a timer request. Anything else goes to the bot, and
so does anything that repeats ("every Friday"), which is a routine. English only.

## Where it rings

On the device where it was set. The iPhone reads the same words itself
(`ios/Sources/CompanionCore/TimerCommands.swift`), so it works with the computer
off. Both versions run `shared/timer-commands.vectors.json`; change them together.

## On the computer

- `server/timers.ts` keeps timers in `timers.json`, so a restart loses none.
  What came due while Atomic was closed rings at the next start.
- `electron/timer-alerts.mjs` rings from the main process, so it sounds with the
  window closed. A timer rings for 2 minutes and an alarm for 10.
- Atomic has to be running. It keeps the computer awake for anything due within
  2 hours; a computer that is asleep, or has its lid closed, rings on waking.
- Up to 50 at once. A timer can be 1 second to 24 hours.

## On the iPhone

- iOS 26 and later: iOS itself rings (AlarmKit), with Atomic closed, and shows
  the countdown on the Lock Screen and in the Dynamic Island. iOS asks once.
- Older versions, or when that is refused: a notification, and the reply says so.
  It may not break through a Focus.
- `ios/App/PhoneTimerCenter.swift` sets them; what a request means and every
  reply is in `ios/Sources/CompanionCore/PhoneTimers.swift`. One-to-one chats,
  voice mode and Pocket Chibi use it. The chats that run a model on the phone
  itself do not yet.
- "Remind me" adds to the iPhone's own Reminders; iOS asks the first time. If
  that is refused, the request goes to the bot.

## Apple Reminders on the Mac

Off until turned on: Settings > AI & accounts > Accounts > Apple > Add reminders.
Until then, "remind me" goes to the bot as before. With it on, asking any bot
adds the reminder to the default list; only the Private Bot gets the tool
(`apple_reminders_create`) for adding them in the course of other work.
