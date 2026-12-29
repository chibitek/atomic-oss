import type { CheckInData } from "./primary-bot.ts"; import type { RelayBotWire } from "./nexus-relay.ts";
/** The client-visible wire model: the exact shapes the server serializes
 * for tasks, bots, messages, and rooms. One home so the server records, the
 * desktop client, and (later) the mobile trees cannot drift apart.
 *
 * Phase A rule: a field here is a promise that the server emits it, byte
 * for byte, in every response and SSE frame that carries the shape. Server
 * records extend these interfaces and keep their private extras in
 * server/store.ts; the wire projection is typed so a new server field
 * fails compilation until it is either declared here or explicitly listed
 * as server-private. */
import type { BotAddonOverrides } from "./addons.ts";
import type { Repo, ThreadWorktree, WorktreeEntry } from "./repos.ts";
import type { ApprovalMode, ApprovalPick, WorkModeWire } from "./approval-mode.ts";
import type { TurnDigest } from "./digest.ts";
import type { BotAvatarCrop } from "./bot-avatar.ts";
import type { MascotBodyId } from "./mascot-bodies.ts";
import type { BotSubscription } from "./subscription-bots.ts";
import type { SecretRequestCardData } from "./credential-request.ts";
import type { TeamSetupRequest } from "./team-setup.ts";
import type { RoutineRequestCardData } from "./routine-request.ts";
import type { ProfileRequestCardData } from "./profile-request.ts";
import type { BotInterviewCardData } from "./bot-interview.ts";
import type { PayPerUseEpisode } from "./engine-tiers.ts";
import type { SkillRequestCardData } from "./skill-request.ts";
import type { QuestionRequestCardData } from "./ask-question.ts";
import type { RoutineRunCardData } from "./routine-run.ts";
import type { GroupGoalRunCardData } from "./group-goal-run.ts";
import type { RuntimeEvent } from "./runtime-events.ts";
import type { Notification } from "./notification.ts";
import type { Routine, RoutineRun } from "./routines.ts";
import type { ThreadKind, WatchMessageMeta, WatchVideoRef } from "./watch-along.ts";
import type { ThreadPreviewRole } from "./thread-preview.ts";
import type { WebhookAttempt, WebhookTrigger } from "./webhooks.ts";
import type { BotTier, ModelClass } from "./engine-tiers.ts";

/** Reasoning-effort levels, ascending. A union of everything any engine
 * accepts; each driver declares the subset its CLI will take. Lives here
 * because it is part of ModelSelection, which rides the wire. */
export const EFFORT_LEVELS = ["none", "low", "medium", "high", "xhigh", "max"] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

/** Narrow untrusted API/config input before it becomes a model selection. */
export function isEffortLevel(value: unknown): value is EffortLevel {
  return typeof value === "string" && (EFFORT_LEVELS as readonly string[]).includes(value);
}

/** "Which model" is a data value carried on the request, never a service
 * binding. instanceId is the routing key. */
export interface ModelSelection {
  instanceId: string;
  model: string;
  /** Optional: no effort means no flag, and the CLI keeps its own default. */
  effort?: EffortLevel;
  /** Explicit model-specific variant. Omitted leaves the native session alone. */
  variant?: string;
}

/** Which cloud computer backs computer: "cloud"; absent means Box. */
export type CloudBackend = "box" | "vps";

/** A place a bot can act. cloud covers both cloud backends — from the
 * person's seat they are the same "cloud computer" panel. */
export type Surface = "cloud" | "vm" | "local" | "browser";

export type MausColor =
  | "green" | "blue" | "red" | "orange" | "purple" | "cyan" | "pink"
  | "yellow" | "teal" | "coral";

/** The face a bot rests on, as one of the engine's state names. Kept as a
 * plain string rather than a union: bots saved under the app's earlier
 * ten-face vocabulary still carry those names. */
export type MausExpression = string;

/** What the bot is doing right now, as the harness sees it. */
export type BotActivity = "working" | "waiting-on-you" | "idle" | "no-signal" | "dead";

/** The bot that opened a thread on itself or a teammate. */
export interface TaskOpenedBy {
  botId: string;
  name: string;
  delegationId?: string;
  /** What kind of conversation the opener made this: "pair" is the one
   * durable conversation between two bots; "work" closes itself once its
   * result has been reported. */
  kind?: "pair" | "work";
  at: number;
}

/** The bot that closed a thread it opened (or one of its own). */
export interface TaskClosedBy {
  botId: string;
  name: string;
  at: number;
}

/** What a task has spent, banked once per settled turn. */
export interface TaskUsage {
  input: number;
  output: number;
  /** cached share of input (context the model re-read); absent on records
   * from builds before it was tracked */
  cachedInput?: number;
  /** null until any turn reported a cost — most engines never do */
  costUsd: number | null;
  turns: number;
  /** the most recent settled turn on its own */
  lastTurn?: { input: number; output: number; cachedInput?: number; costUsd: number | null };
  /** what filled the model's window on the last model call, and the window's size when known */
  context?: { tokens: number; window?: number };
}

/** Accounting for the currently displayed room thread, across all speakers. */
export interface GroupThreadUsage extends TaskUsage {
  lastSpeaker?: { botId: string; name: string };
}

/** One task = one conversation with its own context, thread and provider
 * session. Wire form: no resumeCursors or lastInstanceId — the harness's
 * own bookkeeping that no client has ever used. */
export interface WireTask extends ApprovalPick {
  /** Latest successful response and the exact response the person reviewed. */
  readyResult?: { id: string; at: number };
  reviewedResultId?: string;
  /** Outstanding handoffs, not an active provider turn. */
  waitingForTeammates?: boolean;
  threadId: string;
  title: string;
  createdAt: number;
  /** The first message already drove a title attempt for this thread, so a
   * later one does not rename a thread the person may have retitled. */
  titleFromFirstMessage?: true;
  /** Organizational grouping only; never a directory or provider context. */
  projectId?: string;
  /** Detached routine execution, reachable through its visible results card. */
  routineRunId?: string;
  /** Set when a bot, not a person, opened this thread. */
  openedBy?: TaskOpenedBy;
  /** Set by close_thread; absent while the thread is open. */
  closedBy?: TaskClosedBy;
  /** When the person archived this thread. Absent = unarchived. autoClosedAt: set once when the 30-day rule archived it with its result unreviewed (shared/ready-queue.ts); unarchiving restores it, and it is never auto-closed twice. */
  archivedAt?: number; autoClosedAt?: number;
  /** The person pinned this thread above the update-ordered list. Only true
   * is stored; absence means unpinned. */
  pinned?: boolean;
  /** Epoch ms of the newest message, or createdAt when the thread has none.
   * Server-derived. Clients must not write it. */
  updatedAt?: number;
  /** Epoch ms the person last opened this thread or wrote in it, on any
   * device. Opening the bot lands on the newest (shared/opening-thread.ts).
   * Server-derived; absent until the thread is used, and from servers that
   * predate it. */
  usedAt?: number;
  /** A short plain-text excerpt of the newest text message, for the sidebar's
   * conversation list. Server-derived, like updatedAt. Absent until the
   * thread has a text message. */
  lastPreview?: string;
  /** Who wrote lastPreview. */
  lastRole?: ThreadPreviewRole;
  /** Defaults are copied when a task is created. */
  modelSelection?: ModelSelection;
  approvalMode?: ApprovalMode;
  autoApprove?: boolean;
  alwaysAllow?: string[];
  unread?: boolean;
  /** true after an edit/branch-switch rewound the visible conversation. */
  rewound?: boolean;
  pinnedMessageId?: string;
  /** Runtime-only state, reset on load and never persisted. */
  activity?: BotActivity;
  busy?: boolean;
  /** Epoch ms when this task's current busy stretch began — the chat anchors
   * its elapsed readout here, so the count survives thread switches. Stamped
   * by setTaskActivity on an idle→busy transition; runtime-only like busy. */
  turnStartedAt?: number;
  /** Where this conversation works when pinned; absent = follow the bot. */
  surface?: Surface;
  /** what this task has spent, banked once per turn */
  usage?: TaskUsage;
  /** the folder this task's turns run in, pinned on its first turn. */
  cwd?: string | null;
  /** This thread's own linked repos, primary first; absent = inherit the bot's. */
  repoIds?: string[];
  /** This thread's own "Work in its own worktree" choice; absent = the bot's default. */
  worktree?: boolean;
  /** The primary repo pinned on the first turn (null = started without one). */
  repoPrimary?: string | null;
  /** The worktree Atomic created for this thread, when it opted in. */
  worktreeInfo?: ThreadWorktree;
  /** "watch" for a Watch-Along session; absent for an ordinary chat. */
  kind?: ThreadKind;
  /** The video a watch thread plays. Present exactly when kind is "watch". */
  watch?: WatchVideoRef;
}

/** A lightweight organizational label within one bot. */
export interface BotProject {
  id: string;
  name: string;
  emoji?: string;
}

/** Public, package-authored playbooks installed for a bot. Process
 * guidance only — never executable code, credentials, or grants. */
export interface InstalledPlaybook {
  key: string;
  name: string;
  summary: string;
  triggers: string[];
  instructions: string;
}

/** Listing provenance and connector intent retained for package details
 * and future re-export. It never means the apps are authorized. */
export interface InstalledPackageMetadata {
  id: string;
  name: string;
  release: string;
  requiredApps: Array<{ slug: string; label: string; reason: string; optional?: boolean }>;
  /** Set by an import from another AI tool: the source's id for this bot
   * (e.g. `grokbot:<agent uuid>`), so importing the same backup again finds
   * the bot instead of adding a copy. Not a secret and not an authority. */
  sourceRef?: string;
}

/** A bot as a client may see it. Wire form: no provider session
 * bookkeeping (resumeCursors), no elevation journal (approvalGrant), no
 * settlement receipts (lastProfileRequestId, lastTeamSetupReceipt); the
 * projected tasks are WireTask[] and avatarUrl is always present
 * (null when the bot has none). */
export interface WireBot extends WorkModeWire, RelayBotWire {
  waitingForTeammates?: boolean;
  id: string;
  /** The task selected in the UI; running turns keep their own thread id. */
  threadId: string;
  /** The main conversation clients that predate WireTask.usedAt open the bot
   * on. Kept for them; newer clients open the conversation used most
   * recently instead (shared/opening-thread.ts). */
  mainThreadId?: string;
  /** every task this bot has, newest first, projected like wireTask */
  tasks?: WireTask[];
  /** Projects group this bot's threads; older bots have no projects. */
  projects?: BotProject[];
  name: string;
  title: string;
  description: string;
  /** One or two plain sentences on what this bot can do for its owner.
   * Generated in the background; absent until the first one is written. */
  summary?: string;
  /** The person wrote `summary`; generation never replaces it. */
  summaryEdited?: boolean;
  /** Standing instructions — the persona body. */
  soul?: string;
  /** sha256 of soul, for spotting a SOUL.md edited outside the app. */
  soulHash?: string;
  /** The SOUL.md mirror differed from soul at the last turn dispatch. */
  soulDrift?: boolean;
  notifications: boolean;
  color: MausColor;
  mascotExpression?: MausExpression | null;
  mascotBody?: MascotBodyId | null;
  /** App-owned attachment served as this bot's custom profile image;
   * always present on the wire, null when the bot has none. */
  avatarUrl: string | null;
  /** Mascot, or the crop applied to avatarUrl. */
  avatarCrop?: BotAvatarCrop;
  /** True when any task has unread output. */
  unread: boolean;
  /** Default for new tasks; navigating tasks never changes this value. */
  modelSelection: ModelSelection;
  /** The bot's job, which picks its ladder of engines (shared/engine-tiers.ts).
   * Absent only on records written before tiers; the server derives it. */
  tier?: BotTier;
  /** modelSelection is authoritative: every turn runs on it. Absent (or
   * false) means the bot follows its tier's ladder, and modelSelection is
   * the fallback when nothing on the ladder is ready. A person choosing a
   * model for the bot pins it; "Automatic (by tier)" clears the pin. */
  enginePin?: boolean;
  /** A class a person chose for this bot (shared/engine-tiers.ts,
   * EngineMode): its turns walk that class's ladder instead of its tier's.
   * Never set together with enginePin; absent means the tier's class. */
  modelClass?: ModelClass;
  /** where the bot works ("Works on"). Unset = auto. */
  computer?: Surface | "off";
  /** Which cloud computer backs computer: "cloud"; absent means Box. */
  cloudBackend?: CloudBackend;
  /** Auto mode may prepare/start this bot's managed VPS container. */
  autoStartVps?: boolean;
  /** where NEW tasks run their shell tools; absent = home folder. */
  cwd?: string;
  /** Linked repos for this bot's threads, primary first (Settings > Repos ids). */
  repoIds?: string[];
  /** New threads work in their own git worktree of the primary repo. */
  worktreeDefault?: boolean;
  /** Auto mode: the bot approves its own tool permissions. */
  autoApprove?: boolean;
  /** Canonical approval level. Missing resolves through autoApprove. */
  approvalMode?: ApprovalMode;
  /** Tools this bot may always use without asking. */
  alwaysAllow?: string[];
  /** Speak this bot's replies aloud as they settle, without being asked. */
  speakReplies?: boolean;
  /** This bot's own voice id, so a room of bots doesn't sound like one person. */
  voice?: string;
  /** Queue direct-chat messages behind outstanding delegated work. */
  parkDirectMessages?: boolean;
  /** true after an edit/branch-switch rewound the visible conversation. */
  rewound?: boolean;
  pinned?: boolean;
  /** Epoch ms when the bot was last pinned. Server-set on pin, cleared on
   * unpin; older pins have none and sort after, by name. */
  pinnedAt?: number;
  hidden?: boolean;
  /** Optional labeled divider used to organize this bot in the sidebar. */
  section?: string;
  /** the one message pinned to the top of this bot's active thread */
  pinnedMessageId?: string;
  /** The coordinator for this bot's sidebar section. */
  chiefOfStaff?: boolean;
  /** Set on the one bot Atomic creates itself: Chibi, the General team's
   * Chief of Staff. It cannot be renamed, deleted, archived, moved, or lose
   * the Chief role; see server/builtin-chibi.ts. */
  builtin?: "chibi";
  /** The person's own Private Bot (shared/personal-bot.ts): at most one,
   * created only through /api/personal-bot. It runs only on accounts marked
   * Personal, never on company AI, and no company bot can reach it. */
  personal?: true;
  /** A subscription bot (shared/subscription-bots.ts): Atomic made it when
   * the person signed in to this AI account, and it runs only on that
   * provider's own engine and accounts. Set only by Atomic. */
  subscription?: BotSubscription;
  /** This bot loads its Claude account's claude.ai connectors ("Connected
   * via Claude") even while the app-wide "Also use my Claude Code MCP
   * servers" switch is off. Every Claude subscription bot starts with it on. */
  claudeConnectors?: boolean;
  /** claude.ai connectors (by name) the person turned off for this bot. */
  claudeConnectorsOff?: string[];
  /** The email of the person who created the Private Bot from a signed-in
   * session (absent when it was made at this computer). Only that person, the
   * owner at this computer and devices they paired can see it. */
  privateOwnerEmail?: string;
  /** Owner-selected additional teams this Chief may coordinate. */
  managedSections?: string[];
  /** Pause for human approval before this bot talks to a peer. */ approvePeerComms?: boolean;
  /** Marks a bot as handling client data, PHI, Captures or SIEM: an informational warning on the bot. Only false opts out. */ clientData?: boolean;
  /** Bot ids this bot is allowed to contact. */
  peers?: string[];
  /** Ids of the Google and Microsoft accounts (Settings → Accounts) this bot
   * may use. An explicit list restricts the bot to just those; absent or
   * empty means every non-personal connected account under the default
   * all-company-bots policy (none under oauthAccounts.botGrant=opt-in). */
  accounts?: string[];
  /** Whether this bot gets the app's built-in browser. */
  browser?: boolean;
  /** This bot's own On/Off per add-on (shared/addons.ts); an absent add-on
   * follows Settings → Add-ons. */
  addons?: BotAddonOverrides;
  /** Which of the app-wide MCP servers this bot mounts, by name. */
  mcpServers?: string[];
  /** Id of a named browser profile; absent = the bot's own private session. */
  browserProfile?: string;
  /** Public, package-authored playbooks installed for this bot. */
  playbooks?: InstalledPlaybook[];
  /** Listing provenance for package details and future re-export. */
  installedPackage?: InstalledPackageMetadata;
  /** Aggregate of task and room activity; transient, reset on load. */
  busy?: boolean;
  /** What the bot is doing right now; transient like busy. */
  activity?: BotActivity;
  /** Live frames of this bot's screen are being captured right now: a turn
   * has a preview running and has used the computer or browser. A busy bot
   * without it is working off-screen (text, shell), so a viewer waiting for
   * a frame would wait forever. Transient like busy; older servers omit it. */
  screenLive?: boolean;
  createdAt: number;
  /** Who may see this bot on a workspace several people share. Absent means
   * everyone. Sent to admins only; a member's copy of a bot never carries it. */
  visibility?: BotVisibility;
}

/** Who may see a bot: every signed-in person, admins only, or the listed
 * addresses (and `@domain` entries) plus admins. See server/bot-visibility.ts. */
export type BotVisibility = "everyone" | "admins" | { people: string[] };

/** The person a user message is from, as the server resolved it from their
 * own session. No request body can supply it. `name` is attribution only:
 * nothing may be allowed or refused because of it. `id` is an opaque key the
 * server derives from the authenticated session (the account email when
 * there is one, else the paired session), and decides one thing only: on a
 * workspace shared by several people, whose session may answer the card
 * this request raised. */
export interface ResolvedSender {
  name: string;
  id?: string;
}

/** Who answered a card: a signed-in person (named as their messages are), the
 * owner on this machine, or a session-less local caller on a shared server
 * (`worker`: the Slack worker, or any other process on that machine). */
export type CardAnswerer =
  | { kind: "session"; name: string }
  | { kind: "loopback" }
  | { kind: "worker" };

/** One transcript line. Serialized as stored — the durable delivery
 * identity (roomRequest) rides the wire unchanged. */
export interface WireMessage {
  roomRequest?: { id: string; phase: "request" | "result" };
  id: string;
  role: "bot" | "user";
  kind: "text" | "options" | "activity" | "screen" | "secret" | "marketplace" | "routine.run" | "goal.run" | "digest" | "compaction" | "session-divider";
  text?: string;
  digest?: TurnDigest;
  compaction?: {
    summary: string;
    firstKeptId: string;
    foldedThroughId: string;
    tokensBefore: number;
    by: "person" | "harness";
  };
  /** Durable provider output stored by the harness; renderers receive only
   * the allowlisted /api/attachments URL. */
  attachments?: Array<{ kind: "image"; path: string; mime: string }>;
  card?: OptionCardData;
  secret?: SecretRequestCardData;
  /** A bot pointing the person at Settings > Marketplace (open_marketplace). */
  marketplace?: MarketplaceCardData;
  /** One idempotently updated status card for a routine run. */
  routineRun?: RoutineRunCardData;
  /** Terminal receipt for a bounded multi-bot channel goal. */
  goalRun?: GroupGoalRunCardData; /** A swarm's card (shared/swarm.ts), on a text message for the same reason as botInterview. */ swarm?: import("./swarm.ts").SwarmCardData;
  /** Chibi's "Set up your new bot" card (shared/bot-interview.ts). A text
   * message: a client that cannot draw the card shows its text instead. */
  botInterview?: BotInterviewCardData;
  checkIn?: CheckInData;
  /** activity messages: tool name + outcome. */
  tool?: {
    name: string; ok?: boolean; spoken?: string; setup?: boolean; terminal?: boolean; summary?: string; input?: string; output?: string;
    /** On an error line: what kind of failure it is (shared/runtime-events.ts
     * TurnErrorCategory), so every surface words it the same way. */
    errorCategory?: "connectivity" | "provider" | "account" | "failover_exhausted";
    /** Provider item identity, scoped to the owning turn. */
    itemId?: string;
    /** Whether the harness captured the full redacted result. Private
     * server-local spill paths are not exposed to clients. */
    fullResult?: boolean;
  };
  /** user messages sent INTO a running turn (capabilities.queueing). */
  steered?: boolean;
  /** A user-role message that arrived through the server's HTTP API. */
  via?: "api";
  /** Which person sent this user message, when the workspace has more than
   * one. The server authenticates per person but used to attribute every
   * user turn to the single profile name, so on a shared or paired instance
   * every human collapsed into whoever Settings named — bots addressed the
   * wrong person and remembered work under their name. Absent for the
   * desktop owner's own sends and for every message written before this
   * existed; both still read as the profile name. */
  sender?: ResolvedSender;
  /** Provider turn that produced this message. */
  turnId?: string;
  /** Server-proven originating user message, including supported harness
   * continuations. Absent means external clients must not infer ownership. */
  requestMessageId?: string;
  /** Provider completion outcome, independent of whether it emitted text. */
  turnSucceeded?: boolean;
  /** An exact request was stopped; a restart must not revive an old result. */
  requestCancelled?: boolean;
  /** Set before execution and cleared only after the request's verified
   * final turn and dependencies settle. A restart never clears it. */
  requestPending?: boolean;
  /** The last assistant text item from a settled provider turn. */
  turnTerminal?: boolean;
  /** screen messages: a frame of the bot's computer (base64 image) */
  png?: string;
  mime?: string;
  at: number;
  /** the message this one follows; null = thread root. */
  parentId?: string | null;
  /** Optional flat reply reference for an inline quote. */
  replyToId?: string;
  /** Stable client identity for at-most-once chat POST retries. */
  sendId?: string;
  /** Per-send channel behavior. Absent is legacy quick chat. */
  channelMode?: "chat" | "goal";
  /** group threads: which member said this (sender attribution). */
  from?: { botId: string; name: string; color: string };
  /** Set on a room message a bot pushed in with post_to_room. */
  peerPost?: { unattended?: boolean };
  /** Set on the user-role line another bot delivered into this bot's own
   * conversation (ask_bot, start_thread). When the Chief of Staff sent it:
   * the person it acted for, and the approval grants the person gave in its
   * conversation that this handoff carries (server/approval-grants.ts).
   * Harness-written; the grants themselves are held by the server. */
  peerAsk?: { botId: string; name: string; unattended?: boolean; onBehalfOf?: string; grantIds?: string[] };
  /** A user-role line Atomic itself wrote rather than a person: a routine,
   * webhook or scheduled prompt ("automation"), or history brought over by an
   * import ("import"). Absent on a person's own messages. */
  origin?: "automation" | "import";
  /** The user's own messages Atomic verified and quoted for a peer handoff
   * this message carries; set only by the harness. */
  authorizations?: Array<{ messageId: string; personName: string; conversationBotName: string; at: number; text: string }>;
  /** emoji reactions; by = "user" or a member botId. */
  reactions?: Array<{ emoji: string; by: string }>;
  /** comm chips: "Messaged @X", linking to the bot-bot channel. */
  comm?: { groupId: string; threadId?: string; withBotId: string; withName: string; withColor: string };
  /** thread chips: "Opened thread #Title on @X". */
  threadRef?: { botId: string; threadId: string; title: string };
  /** user messages waiting in the steer-queue while the bot is mid-turn. */
  queued?: boolean;
  /** steer-queue entry this drained user line came from. */
  queueId?: string;
  /** Watch-Along: the video second this message is about; set only by the
   * harness. */
  watch?: WatchMessageMeta;
}

export interface OptionCardData {
  title: string;
  subtitle: string;
  options: string[];
  answered?: string;
  /** What was actually answered, when the answer is words rather than a
   * verdict. */
  answeredText?: string;
  dismissed?: boolean;
  /** Who settled the card, when a person or service answered it. */
  answeredBy?: CardAnswerer;
  /** Present when this card is a live provider ask (approval/question). */
  requestId?: string;
  /** permission cards: the tool being requested. */
  tool?: string;
  /** why this card is waiting: guard, mode, sandbox or delivery error. */
  held?: string;
  /** Catalog key for held when it is one of the fixed notes. */
  heldCode?: string;
  /** the narrow grant "always allow" remembers for a harness-native card. */
  allowKey?: string;
  /** the provider can remember an allow for the rest of its session. */
  allowSession?: boolean;
  /** Local actions never share remembered grants with cloud/tool approvals. */
  approvalScope?: "local-computer";
  /** A durable chat-created routine proposal. */
  routineRequest?: RoutineRequestCardData;
  /** A durable profile-change proposal (propose_profile). */
  profileRequest?: ProfileRequestCardData;
  teamSetupRequest?: TeamSetupRequest;
  /** A durable learned-skill proposal. */
  skillRequest?: SkillRequestCardData;
  /** A provider's structured question set; an Adobe app edit's plan and previews (shared/adobe-edit.ts). */
  questionRequest?: QuestionRequestCardData; adobeEdit?: import("./adobe-edit.ts").AdobeEditCardData;
}

/** Where a Marketplace match comes from: a server the person already added,
 * an account built into Atomic (Settings > Accounts), Atomic's featured official servers, the vendor's
 * connector in the person's Claude account, or nothing. Never community. */
export type MarketplaceSource = "added" | "account" | "featured" | "claude" | "none";

/** The card a bot's open_marketplace call leaves in the transcript. */
export interface MarketplaceCardData {
  /** The service as the person named it; pre-fills the Marketplace search. */
  query: string;
  /** Display name: the matched entry's, or the query when nothing matched. */
  name: string;
  /** added:<server name>, account:<provider>, featured:<id> or claude:<id>. Absent with source none. */
  serverId?: string;
  source: MarketplaceSource;
}

export type { SecretRequestCardData } from "./credential-request.ts";

export type GroupDefaultResponder =
  | { kind: "member"; botId: string }
  | { kind: "everyone" }
  | { kind: "mentions" };

/** One independent conversation inside a user-created channel. */
export interface GroupTask {
  threadId: string;
  title: string;
  createdAt: number;
  pinnedCwd?: string | null;
  /** This thread's own linked repos, primary first; absent = inherit the room's. */
  repoIds?: string[];
  /** This thread's own "Work in its own worktree" choice; absent = the room's default. */
  worktree?: boolean;
  /** The primary repo pinned on the first turn (null = started without one). */
  repoPrimary?: string | null;
  /** The worktree Atomic created for this thread, when it opted in. */
  worktreeInfo?: ThreadWorktree;
  pinnedMessageId?: string;
  /** The person pinned this channel thread above the update-ordered list. */
  pinned?: boolean;
  /** Epoch ms of the newest message, or createdAt when the thread has none. */
  updatedAt?: number;
  /** Short excerpt of the newest text message; see WireTask.lastPreview. */
  lastPreview?: string;
  lastRole?: ThreadPreviewRole;
  /** The first message already drove a title attempt for this thread, so a
   * later one does not rename a room the person may have retitled. */
  titleFromFirstMessage?: true;
}

/** A room as a client may see it: the record plus the computed working
 * flag (publicGroupState). */
export interface WireGroup {
  /** Computed from the usage ledger, not stored in groups.json. */
  usage?: GroupThreadUsage | null;
  id: string;
  /** The active task's thread. Direct-message channels stay single-threaded. */
  threadId: string;
  /** User-created channels have independent tasks, newest first. */
  tasks?: GroupTask[];
  name: string;
  memberIds: string[];
  defaultResponder: GroupDefaultResponder;
  /** The room's shared instructions. */
  bulletin: string;
  unread: boolean;
  createdAt: number;
  /** true for auto-created bot-bot channels. */
  dm?: boolean;
  /** transient: the member currently running a turn. */
  busyBotId?: string | null;
  /** transient: when the busy member's turn started, for the elapsed
   * readout — the group-side twin of a task's turnStartedAt, stamped on
   * every transition into a busy speaker (never persisted) */
  turnStartedAt?: number;
  /** the room's shared desk; absent = each member's own default. */
  cwd?: string;
  /** Linked repos for this room's threads, primary first (Settings > Repos ids). */
  repoIds?: string[];
  /** New room threads work in their own git worktree of the primary repo. */
  worktreeDefault?: boolean;
  /** Compatibility mirror of the active task's pinned folder. */
  pinnedCwd?: string | null;
  /** Compatibility mirror of the active task's pinned message. */
  pinnedMessageId?: string;
  /** sidebar section heading this room is filed under. */
  section?: string;
  /** The person pinned this room to the top of the sidebar. Only true is
   * stored; absence means unpinned. */
  pinned?: true;
  /** Epoch ms when the room was pinned; cleared with the pin. */
  pinnedAt?: number;
  /** New user-created rooms start with setup pending. */
  setupCompletedAt?: number | null;
  setupSkippedAt?: number | null;
  /** The narrowest audience this room has ever had (see
   * server/bot-visibility.ts): a bot leaving never widens who may see the
   * transcript. Sent to admins only. */
  audienceFloor?: BotVisibility;
  /** True while any member (or hand-off) is mid-turn. Computed at
   * projection time, never persisted. */
  working: boolean;
}

// ── live wire frames ───────────────────────────────────────────────────
// Derived from the client's frame switch (src/state/store.tsx handleFrame)
// cross-checked against every server broadcast site: one member per kind
// the app consumes, payload typed by the shape that actually goes over the
// wire. Transport-owned frames (hello, ping) stay in src/lib/live-events.

/** Pending steer-queue chips, as `queuedSteerSnapshot` emits them and the
 * `bot.queued` frame carries them: threadId → queued items. */
export type BotQueuedMessages = Record<string, Array<{ queueId: string; text: string; reason?: "capacity" }>>;

export type ServerFrame =
  | { kind: "sections"; sections: string[] }
  | { kind: "bot.queued"; queues: BotQueuedMessages }
  | { kind: "message"; threadId: string; message: WireMessage }
  | { kind: "message.patch"; threadId: string; message: WireMessage }
  | { kind: "thread"; threadId: string; activeLeafId: string }
  | { kind: "bot"; bot: WireBot }
  | { kind: "group"; group: WireGroup }
  | { kind: "notify"; notification: Notification }
  | { kind: "group.deleted"; groupId: string }
  /** Team Rooms changed (server/team-rooms/); the client refetches. */
  | { kind: "team-rooms"; roomId: string | null }
  | { kind: "timers"; timers: import("./timers.ts").AtomicTimer[] } | { kind: "routine"; routine: Routine }
  | { kind: "routine.deleted"; routineId: string }
  | { kind: "routine.run"; run: RoutineRun }
  | { kind: "webhook"; webhook: WebhookTrigger }
  | { kind: "webhook.attempt"; attempt: WebhookAttempt }
  | { kind: "webhook.deleted"; webhookId: string }
  | { kind: "runtime"; event: RuntimeEvent }
  /** Every subscription that could serve a turn is resting, so Atomic is on
   * pay-per-use API keys (server/pay-per-use.ts): sent when an episode
   * starts, is paused or resumed, and ends. Administrator streams only. */
  | { kind: "engines.pay_per_use"; episode: PayPerUseEpisode }
  | { kind: "screen"; botId: string; threadId: string; png: string; mime?: string }
  | { kind: "computer"; botId: string; state: "provisioning" | "waking" }
  | { kind: "computer-control"; botId: string; held: boolean; helpReason: string | null }
  | { kind: "bot.deleted"; botId: string }
  /** Settings > Repos changed; Administrator streams only. */
  | { kind: "repos"; repos: Repo[]; worktrees: WorktreeEntry[] }
  /** The config status object spread flat into the frame; its full typing
   * is the deferred client-model extraction (see j1-phase-bc-progress). */
  | ({ kind: "config" } & Record<string, unknown>);
