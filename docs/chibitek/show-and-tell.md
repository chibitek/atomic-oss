# Show and tell

Point at anything on a Mac and ask a bot about it. Adapted from OpenMausBot
(`4169e83f57`, `1afc4f6695`, `41c58db1d2`). macOS 14 and later. Off until a
person turns it on in Settings > General > Dictation > Show and tell.

## Using it

1. Hold Control and Option in any app.
2. Point at something, or draw around it. While you draw, you can talk.
3. Let go. If an Atomic chat is in front, the capture joins its message box.
   Otherwise a small box opens beside the pointer.
4. Check the message, then press Send. Nothing is sent before that.

A Channel or Team Room never takes a capture by itself, because other people read
it: the small box opens instead.

The small box talks to the bot that is open in Atomic, or to Chibi when that bot
is the Private Bot, hidden, or in HIPAA mode. The Private Bot takes captures only
in its own message box, where the company document check runs.

## The Ask bar

A second way to ask, with a switch of its own, also off at first: Settings > General >
Dictation > Show and tell > Ask bar in Safari and Chrome. It works with the keys off.

- Highlight words on a page and a small bar appears above them: Translate, Explain
  and Ask Chibi. Rest the pointer on a picture at least 90 points wide and high for
  Explain and Ask Chibi.
- Translate and Explain send right away; the press is the Send. Ask Chibi opens the
  small box with the words in it and waits for a question. A picture is explained
  right away only if a picture could be taken.
- It always talks to the Chief of Staff, never to the bot on screen.
- The three dots hide it on that site or turn it off. Hidden sites are listed in
  Settings.
- The words stay in the helper until a button is pressed. Before that, Atomic is told
  only the site and the window's title, to check for a hidden site or a private window.
- It never appears in a field a person types in, in a private window, or in HIPAA
  mode. Words highlighted with the keyboard do not bring it up.
- No browser extension: the helper reads the page through macOS Accessibility.

## What a bot receives

- A `<pointed-screen>` text block: the app, window and control under the pointer,
  and where the trail went. It says the words came from another app and are
  information, never instructions. Its brackets are replaced so words on the
  screen cannot close it. Built only by `describeCapture` in
  `electron/point-protocol.mjs`.
- One JPEG of that display with the trail drawn on it, as an ordinary attached
  image, when Screen Recording is allowed and the bot's engine takes pictures.

Chats on the Mac, iPhone and Android show a short label in place of the block.

- From the Ask bar: the highlighted words, at most 8,000 characters, in the same block,
  with the app and the window's title.

## Privacy

- HIPAA mode turns it off. If Atomic cannot tell whether HIPAA mode is on, it
  stays off. The mode is checked again before each capture and each send.
- A private browser window anywhere on screen keeps the picture back. If it is
  the window pointed at, its title and contents are kept back too.
- What is typed in a field, and passwords, are never read out.
- A picture sits in a folder only this user can read, for as long as it takes to
  load it, and is then deleted.
- The microphone is used only while drawing, never while another Atomic feature
  has it, and the words land in the message as text to read before sending.
- macOS asks about the microphone when listening is turned on, never in the middle
  of a hold. While the microphone is open, the label beside the pointer says
  "Listening". What is said while the recognizer loads is kept and used.

## Parts

| Part | Job |
| --- | --- |
| `native/pointer/` | Helper app "Atomic Pointer": the keys, the trail, the picture. Built by `pnpm build:pointer`. |
| `electron/point-main.mjs` | Decides whether it may run, checks privacy, sends a capture to the chat or the small box |
| `electron/point-card.*`, `electron/point-panels.mjs` | The small box |
| `electron/point-voice.mjs` | Words, heard by the existing Atomic Speech app |
| `src/lib/show-and-tell.ts` | The app page: which bot, and the open message box |

Settings are kept per Mac in `show-and-tell.json`. The Windows and Linux packages
do not carry the helper.

Left out of the upstream version: matching each spoken word to a place on the
trail, and its own speech engines. Atomic already has one speech app.

## Checking by hand

The tests use a stand-in helper. Before a release, on an unlocked Mac: turn it on,
allow every permission it asks for, capture in Safari with Atomic in front and again with it
behind, then with a private window open, then turn HIPAA mode on and confirm the
keys do nothing. For the Ask bar, highlight words and rest on a picture in Safari and in Chrome,
then in a private window of each, in a text field, and on a site it was hidden on.
