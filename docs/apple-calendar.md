# Apple Calendar

Your Private Bot can read your Apple calendars. If you turn it on, it can also add and change events.
Changes sync to every device and app that uses the same calendar, including Hiyori.

Both are off until you turn them on in Settings > Accounts > Apple.

## On a Mac

Atomic uses the Mac's own calendars, so there is no Apple sign-in. Turn on **Apple Calendar** to let the bot read, and
**Add and change calendar events** to let it write. macOS asks you to allow Atomic the first time.
This covers iCloud and every other account in the Calendar app.

## Without a Mac

On Windows, Linux or a server, sign in with your Apple ID and an app-specific password. Make one at
account.apple.com under Sign-In and Security. Atomic checks it with iCloud and keeps it encrypted. It is never put in a
backup, shown again or given to a bot. This covers iCloud calendars only.

## What a bot will not do

- Change an event that has guests, because Apple would email them.
- Change a calendar you can only view.
- Delete an event.
- Guess which day of a repeating event you mean. On a Mac it can change one day, that day and later ones, or the whole
  series. With an Apple ID it can change only the title, place or notes of the whole series.
