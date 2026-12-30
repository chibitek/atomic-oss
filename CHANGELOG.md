# Changelog

## 0.2.8-oss.1 - 2026-12-29

Atomic by chieOS 0.2.8-oss.1 is a pre-release of the open-source edition. It comes before 0.2.8 in version order, so a later open-source release can use the same version number once every feature it should contain has been reviewed.

#### A separate open-source edition
- **Features removed from the code:** the open-source edition now physically removes the chieOS-only features, instead of shipping them inactive. These are chieOS sign-in, Nexus memory and relay, syncing PAW (Personal Artificial Workflows) between machines, Team Rooms and Channels, the Pocket Chibi Mochii tools, Stiki persona governance, the Biggie Email Inbox Manager template, and the chieOS Marketplace shelf and company MCP tenancy. The public code now matches what this edition actually provides.
- **Local PAW:** PAW, which holds your workflows, skills and AI instructions, stays local on your computer. Syncing it between machines is a Nexus feature.
- **Built-in Chibi:** Chibi uses a built-in default persona, so the open-source edition works without Stiki controlling that persona.
- **About chieOS:** where a removed feature used to appear, a short note says that it is part of chieOS and links to https://chieos.com. This lets you know where to find the feature without interrupting your work.
- **Public Atomic Engine build:** a new build path packages Atomic Engine from the clean MIT-licensed upstream https://github.com/NousResearch/hermes-agent. It refuses to build from a checkout containing Chibitek-only folders, so anyone can build a public engine. This release contains source code only.

#### New features
- **Review templates for routines:** four routine templates scan sources, suggest improvements, suggest SEO and AEO changes, or review a newsletter before it goes out. They save a paused routine for you to review, and an approval gate keeps the bot from sending, publishing or deploying anything without your approval.
- **Templates gallery:** browse, filter and preview templates from a configured community or team library. Templates are checked for secrets and personal data before they are accepted.
- **Existing browser profiles on Mac:** you can choose to let the Cua Driver use a browser profile you are already signed in to. This is off by default and you can revoke it at any time, so your signed-in browser sessions stay under your control.
- **Consistent naming:** public documentation now uses PAW throughout.

The production features released up to Atomic 0.2.8 were already included in open-source 0.2.7, wherever they apply to this edition.
## 0.2.7 - 2026-12-29

Atomic by chieOS 0.2.7 brings the open-source edition up to date from 0.1.217. This version is deliberately below the current hosted edition so a later open-source release can catch up.

### Atomic Live and working on your computer
- **Atomic Live:** control your computer live by voice or typing from a compact pill, with a frosted Chibi HUD, visual targeting and hands-free conversation on desktop and iPhone. You can ask for help with what is in front of you without switching to a chat window. Safety rules block risky actions, and a privacy shield and capture protection keep sensitive content out of view.
- **Show and tell and Ask bar (macOS 14+):** hold Control and Option, then point or draw to ask a bot about something on screen. Highlight words or pictures in Safari or Chrome to explain, ask about or translate them, so describing what you mean takes less typing.
- **Computer tools and takeover:** faster Mac tools open and focus apps and open links, and local takeover controls let you take the computer back from a bot at any time.
- **Settings > Permissions:** Auto-review rules and This computer settings are in one place, making it easier to see and change what a bot may do.

### Voice and reminders
- **Voice mode:** a full-screen pulsing atom with six visual styles on iPhone and Mac gives voice conversations a clear, focused view.
- **Windows dictation:** a downloadable Parakeet model provides dictation, with Windows speech as a fallback when the model is unavailable.
- **Timers, alarms and reminders:** Atomic answers timer and alarm requests without waiting for a model. Timers also work on iPhone, and optional Apple Reminders on Mac (off by default) lets you keep reminders where you already use them.

### Models and engines
- **Automatic fallback:** when a model fails, an engine refuses a pinned model, a subscription reaches its usage limit, a hosting provider stops, or a conversation exceeds its context, Atomic moves to another suitable model or engine. Conversations continue instead of stopping midway or repeating completed terminal work.
- **Local models:** a predictable picker chooses the largest local model that fits your computer's memory, with a switch for computers that run other services. This avoids choosing a model that makes the computer run out of memory.
- **Free models:** Allow free models is now a single tap, and a free account offers its best graded model, making it easier to start without paying.
- **Privacy labels and comparison:** provider cards and the model picker show data privacy labels so you can choose where your data goes. Compare mode lets you compare bots' responses before deciding which to keep.
- **Accounts:** Settings shows which account each subscription uses and offers a Test button for every account. Permanent failures stop retrying, and the Private Bot asks before using an unapproved company pay-per-use key, preventing unexpected charges.
- **More models and providers:** additional Claude models and Abliteration as an API-key provider are available. A running turn keeps its engine plan when class settings change, and recovery handles a bot whose assigned model no longer matches its access.

### Bots, teams and goals
- **Chibi coordinates the team:** bots work together through Chibi, your Chief of Staff, and hand work to teammates by default. Chibi sees all team handoffs, so work does not get lost between bots.
- **Swarm:** after you press Run, one large job is split into parallel parts. Failed parts can be retried, and shared written plans keep everyone on the same task.
- **Goals:** the message box shows goal progress with Pause and Stop, and starting a new goal lets you keep or replace the current one. Ordinary tasks proceed once assigned, and approved scopes carry through restarts and handoffs, reducing repeated approval requests.
- **Pause and team map:** pause a bot or a whole team from the sidebar, and drag to change which Chief of Staff runs each team.
- **Linked Chibis:** hand a task to Chibi on another of your desktops.

### Connectors and Marketplace
- **Marketplace:** search the official MCP catalog and the public MCP Registry and install connectors in one step. New featured services are included.
- **Connector controls:** find a service you already added, allow it with one click, and choose which bots can use it.
- **Recovery:** missing catalogs are retried, blocked work is named, failed connectors explain why, and connector limits are shown. Hermes now supports up to 64 connectors.

### Email, calendar and setup
- **Email approval:** before sending Google or Microsoft email, Atomic shows the recipients, subject and body, then checks that the draft has not changed.
- **Google accounts:** one "Turn on all" button enables the remaining features of an account.
- **Apple Calendar:** the Private Bot can use Apple Calendar on Mac, or iCloud by Apple ID elsewhere. Changes stay off until you turn them on.
- **First run and mobile:** choose how independently Atomic works on first launch. Signing in on iPhone is optional.
- **Channels:** replies choose an engine that can answer in that Channel.

### iPhone and Pocket Chibi
- **This iPhone:** start voice conversations from the chat screen, add custom instructions, and keep the iPhone chat choice you made, with a clear indication of where the chat runs.
- **On-device models:** models are grouped by size and checked against available memory. New models, an on-device reply voice and ten built-in UI design skills are included, so more work can happen on the phone.
- **Pocket Chibi:** use several Chibi devices and glasses, with web search and weather from the iPhone, live words on the device, timers and files.
- **Mobile interface:** Marketplace settings and safe links, a unified session composer and compact Goal mode.

### Security and approvals
- **GOD MODE:** the desktop approval picker includes GOD MODE, which continues routine work and stops before actions that are irreversible, cost money or weaken security.
- **Adobe edit card:** Illustrator (Beta) edits always wait for Allow, then Keep or Revert, so changes to your artwork remain under your control.
- **Audit and redaction:** optional audit streaming over OTLP or syslog, logged audit exports and a desktop Activity tab make bot actions reviewable. Secret redaction fails closed at any depth.
- **Security updates:** Electron and other security fixes from upstream, including token redaction, symlink and path checks, and IPC frame checks.
- **Backups:** encrypted full backup specification and higher backup limits.

### Interface and installation
- **Less clutter:** a simpler conversation header puts less-used actions under More options. The sidebar separates bots and group chats and can sort manually, by recent activity or alphabetically.
- **Messages and files:** messages sent while a bot is working are queued, with keyboard shortcuts to Queue or Steer. Save a single reply as Markdown, attach files up to 1 GB, and open HTML links and attachments as rendered pages after choosing to review them.
- **Skills:** bundled skills are updated, and Diagram Design creates diagrams with offline fonts.
- **Consistent naming:** inherited OpenMaus and Hermes names were removed from screens and store graphics.
- **Installation:** Mac updates and PKG installation no longer get stuck on the password dialog, and an Ubuntu ARM64 package is available for NVIDIA Spark.

### Not included yet
Some features that integrate with chieOS ship inactive or are omitted from this open-source release. These include the default Atomic Engine distribution, chieOS sign-in, company connectors, Nexus memory and sync, and shared Team Rooms and Channels. Internal Chibitek-only features and the prebuilt Pocket Chibi firmware are also omitted. We plan to bring the decoupled features over in a later release.
