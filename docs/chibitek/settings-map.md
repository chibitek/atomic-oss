# Settings map

The Settings window had grown to about twenty items in one flat list, and the
Marketplace was only reachable from a separate Plugins window. This page lists
what each item held, the new map, and where every old item went. The map
itself lives in `src/lib/settings-map.ts`; this page explains it.

## Inventory (before)

Audience: **Everyone** = every desktop user; **Owner** = the workspace owner or
an admin; **Hosted** = a workspace served to a browser; **Managed** = a
company-managed (MDM) computer; **Developer** = people who code with Atomic.

| Old item (section id) | What it held (components) | Audience |
| --- | --- | --- |
| General (`general`) | Full access (GOD MODE) card; Profile (name, email, About me); PAW (Personal Artificial Workflows) card; Chibi (Primary Bot) sweeps; app language; effort for new bots; default bot settings; maximum turn length; running threads per bot; thread cleanup; replay tour and welcome; updates and early updates (managed by MDM when set); diagnostics export | Everyone |
| Private Bot (`personalBot`) | `PersonalBotSettings`: create or open your own private bot | Everyone on their desktop, not hosted members |
| Setup (`setup`) | `SetupChecklist`: each setup step, done or skipped, with Continue to rerun it | Owner |
| Connected workspaces (`desktopWorkspaces`) | `ConnectedWorkspacesSettings`: hosted workspaces this desktop can switch to | Desktop app |
| Organisation (`organization`) | `OrganizationSettings`: enroll this computer with a company server | Managed |
| Appearance (`appearance`) | Light, Dark, System appearance; skin picker; show threads; show tool calls | Everyone (also on a remote client) |
| Experimental (`experimental`) | Skill authoring and built-in browser switches; browser profiles | Everyone |
| AI providers (`engines`, with old aliases `connections` and `engineTiers`) | Tabs: Subscriptions (`EnginesSettings`, `LocalModelsSettings`), API keys (pay-per-use keys, `PayPerUseEngines`), Classes and failover (`EngineTiersSection`) | Everyone; tiers are advanced |
| Add-ons (`addons`) | `AddonsSettings`: vetted add-ons that ship with Atomic, one switch each | Everyone |
| Accounts (`accounts`) | `AccountsSettings`: Google and Microsoft sign-in for mail, calendar, files | Everyone |
| Connected assistants (`assistants`) | `ConnectedAssistantsSection`: Claude Code and other MCP clients connected to Atomic, with revoke | Developer |
| Remote access (`companion`, alias `remote`) | `RemoteComputerSection`, custom domain, `ServerPairingCard`, phone `CompanionSection`, Tailscale | Everyone with a phone; custom domain is advanced |
| Computers (`computer`) | Hosted computer key and VPS connection; local VM (`LocalComputerSection`) | Advanced |
| Repos (`repos`) | `ReposSettings`: linked Git repos and worktrees | Developer |
| Usage (`usage`) | `UsageSection`: spend per bot | Everyone |
| People (`people`) | `PeopleSection`: who may sign in, roles, invites | Hosted, Owner |
| Activity (`activity`) | `ActivitySection`: admin audit log, CSV export | Hosted, Owner |
| Backups (`backups`) | Workspace backups and optional company cloud backups | Everyone |
| Workspaces (`workspaces`) | `WorkspacesSection`: client workspaces on a fleet server | Operator (enterprise fleet agent only) |

### Plugins window (`src/components/PluginsPanel.tsx`)

Opened from the sidebar's **Tools > Marketplace** and from bot settings.

| Tab | What it held |
| --- | --- |
| Connected apps > Marketplace | MCP Marketplace (`McpMarketplace.tsx`): official servers only. Search with Best match, Recommended for your business, featured GitHub, Vercel, Supabase and others, and Through your Claude account; no community servers from the public MCP Registry |
| Connected apps > Connected | Apps connected through the old third-party integration, with accounts and Disconnect (removed 2026-10-09) |
| MCP servers | `McpServersPanel`: servers you added, test and turn on, custom servers |

Skills are per bot (Bot settings > Skills), not workspace-wide, so they stay in
bot settings.

### Sidebar Tools menu

Team map, Automations, Marketplace. Marketplace opened the Plugins window.

## New map

Eight top-level items. Items with more than one tab show a tab bar under the
title; a narrow window shows one picker grouped by item instead.

| # | Item | Tabs |
| --- | --- | --- |
| 1 | General | Basics, Appearance, Bots and threads, Dictation, Setup |
| 2 | **Marketplace** (accent icon) | Discover, MCP servers, Add-ons |
| 3 | Private Bot | (none) |
| 4 | AI and accounts | Subscriptions, API keys, Classes and failover, Google and Microsoft, Connected assistants |
| 5 | Devices and remote access | Remote access, Computers |
| 6 | Workspaces and repos | Repos, Connected workspaces, Backups |
| 7 | Usage and admin | Usage, People, Activity, Client workspaces, Organisation |
| 8 | Experimental | (none) |

Tabs a person cannot use are hidden, with the same rules as before: People and
Activity only on a hosted workspace (Activity for admins), Client workspaces
only where a fleet agent exists, Organisation only on a desktop with the
enrollment bridge, Setup and Private Bot not for hosted members, Connected
assistants only on the desktop. A desktop that is a remote client of a hosted
workspace sees Appearance, Marketplace, Remote access and Connected workspaces.

## Old item to new location

Every old section id is still a valid `toggleAppSettings` section; it now
opens its tab. `remote` is an alias of `companion`.

| Old item (id) | New location |
| --- | --- |
| General (`general`) | General > Basics (Full access, Profile, PAW, language, tour, updates, diagnostics) and General > Bots and threads (Chibi, new-bot effort and defaults, turn length, running threads, cleanup) |
| Appearance (`appearance`) | General > Appearance |
| Setup (`setup`) | General > Setup |
| (new) chieOS account (in `general`) | General > Basics, under Profile: Sign in with chieOS (Google or Microsoft), then "Signed in as <name>, <company or No company>" and Sign out. Desktop app only, not on a remote client. Team Rooms and the chieOS MCP servers need it; nothing else does (`electron/stiki-signin.mjs`) |
| (new) Dictation (`dictation`) | General > Dictation: dictation in any Mac app and the workspace HIPAA mode switch (`docs/chibitek/dictation.md`) |
| (new) Watch-Along (`watchAlong`) | General > Watch-Along: where a Watch-Along session's transcript may come from, shown only with Chibitek access (`apps/docs/content/docs/features/watch-along.mdx`) |
| Private Bot (`personalBot`) | Private Bot |
| Add-ons (`addons`) | Marketplace > Add-ons |
| Plugins window: Marketplace | Marketplace > Discover (`marketplace`) |
| Plugins window: Connected | Removed on 2026-10-09; apps connect through vendor MCP servers in Marketplace > MCP servers |
| Plugins window: MCP servers | Marketplace > MCP servers (`mcpServers`) |
| AI providers (`engines`) | AI and accounts > Subscriptions |
| AI providers > API keys (`connections`) | AI and accounts > API keys |
| AI providers > Classes and failover (`engineTiers`) | AI and accounts > Classes and failover |
| Accounts (`accounts`) | AI and accounts > Google and Microsoft |
| Connected assistants (`assistants`) | AI and accounts > Connected assistants |
| Remote access (`companion`, `remote`) | Devices and remote access > Remote access |
| Computers (`computer`) | Devices and remote access > Computers |
| Repos (`repos`) | Workspaces and repos > Repos |
| Connected workspaces (`desktopWorkspaces`) | Workspaces and repos > Connected workspaces |
| Backups (`backups`) | Workspaces and repos > Backups |
| Usage (`usage`) | Usage and admin > Usage |
| People (`people`) | Usage and admin > People |
| Activity (`activity`) | Usage and admin > Activity |
| Workspaces (`workspaces`) | Usage and admin > Client workspaces |
| Organisation (`organization`) | Usage and admin > Organisation |
| Experimental (`experimental`) | Experimental |

## Entry points

- Sidebar **Tools > Marketplace** opens Settings > Marketplace. The guided
  tour's Marketplace step points at the same place.
- Bot settings: "Connect an app" opens Marketplace > Discover; an MCP server's
  reason opens Marketplace > MCP servers.
- The Plugins window still works for anything that opens it directly.

## Search

Search matches the item name, the tab name, and each tab's keywords. While a
search is active the sidebar lists, under each item, the tabs that matched, and
the window jumps to the first match.

### Appearance

Settings > General > Appearance offers Light, Dark and System. New installations
start in Light. System follows the operating system while Atomic is open.
Existing saved skins are preserved; choosing a skin selects its light or dark
appearance and stops following System. The preference stays on this device.

On iPhone and iPad, Settings > Appearance provides the same three choices.
Light is the initial choice. System uses the device appearance; changes apply
throughout the app without reconnecting the conversation.
