# Team Room: design and build plan

Status: v1 built on 2026-10-02 behind `features.teamRooms` (off by default); see Section 11 for what
works, what differs from this design, and what remains. Supersedes the Team Room part of
`team-room-and-personal-bot.md` (the Private Bot part of that doc stands; "Private Bot" is now
called **Private Bot**). Mochii task: Team Room, 003a95eb.

Written so Erick Grau and Claude can start building in the next Atomic version. Section 1 is the
decisions; the rest is how.

## 1. Decisions

Decided by Erick on 2026-10-02:

1. **Team Room is built into Atomic, not Slack.**
2. **Invite by link, and each person brings their own bots.** Once an invite link exists, anyone
   who joins can bring any bot they made in their own Atomic into the room. Each bot runs on its
   owner's Atomic and its owner's subscriptions. There is no shared room bot.
3. **Realm scope comes later, hooks now.** v1 rooms are link-based and not locked to one company
   (realm). Later: an option to lock a room to the creator's realm, and an Administrator ability to
   allow people from other realms. The schema and policy hooks for both are designed now
   (Section 4.3).

### Why native (the trade-offs behind decision 1)

| | Native in Atomic | Slack |
| --- | --- | --- |
| Client fit | Works for everyone who has Atomic. Moveen does not use Slack; Kevin asked to share a thread in Atomic. | Only for orgs on Slack; each client installs a Chibitek Slack app. |
| Identity | Stiki user, verified. | Slack user id; mapping it to a Stiki user by email re-creates the email-trust (nOAuth) problem. |
| HIPAA | Chibitek controls storage, retention and audit. | PHI in Slack needs Enterprise Grid with a BAA; most clients do not have it. |
| iPhone | The Atomic iPhone app already renders threads. | Slack's app, not Atomic. |
| Official harness | Work, approvals and audit stay in Atomic. | Chat in Slack, approvals and settings in Atomic. |
| Speed and cost | About 2 weeks including prerequisites; one small backend. | Not cheaper: still a hosted service, identity linking, per-workspace install, Slack app review. |
| What Slack does better | | Presence, notifications and mobile push for free. We build these (Sections 7 and 8). |

### Why each person's own bots (decision 2)

- It matches how Atomic runs: every bot already runs on its owner's computer. A bot in a room is
  the same bot with a new place to talk.
- Billing and failover need no new model: the bot's owner pays (Section 6).
- Every answer, tool call and approval has one human owner.
- Kevin's case fits exactly: Kevin brings his acquisition bot, Mike joins by link, both ask it,
  and Mike can bring his own bots too.
- Cost of the choice: a bot is "away" when its owner's computer is off, until the always-on server
  (`always-on-server.md`) can host it.

## 2. v1: Team Room by invite link (next version)

What the person sees:

1. **Create.** Two entry points: **Share** on any thread with one of their bots (Kevin's case: the
   room starts with that thread's history and that bot), and **New Team Room** in the sidebar
   (empty room). The creator is the room owner.
2. **Invite link.** "Create invite link" gives a link such as
   `https://auth.example.invalid/atomic/join/<token>`, with an expiry (1 day, **7 days** default, 30
   days) and a use limit (single use, **10 uses** default, unlimited until expiry). The owner can
   copy it, see who joined through it, and **revoke** it. Revoking stops new joins; it does not
   remove people already in the room (the owner removes them separately).
3. **Join.** Opening the link opens Atomic (or the Atomic download page if it is not installed).
   Joining requires **Stiki sign-in**; identity is the verified Stiki user, never a typed name or
   email. Before joining, a preview: room name, who invited you, the members and their companies,
   the bots in the room, and the cross-company banner when it applies. Then **Join**.
4. **Talk.** Humans talk freely. A bot answers only when someone @mentions it.
5. **Bring your bots.** Any member can add any bot they made in their own Atomic ("Add my bot"),
   except their Private Bot. The bot is labelled with its owner ("Acquisition Bot · Kevin",
   "Chibi · Mike") and runs on its owner's Atomic and subscriptions.
6. **Approvals.** Anything a bot would do that commits its owner (send email, accept a meeting,
   create or assign a Mochii task, share a file, any write tool) asks **its owner**, even when
   someone else asked. The room shows "Waiting for Kevin to approve".
7. **Leave and remove.** Members can leave; the owner can remove people and bots. A bot's owner
   can remove their bot at any time.

In v1:

- Up to 20 people and 20 bots per room.
- Rooms are open to anyone with a valid link and a Stiki sign-in, subject to the safeguards in
  Section 3.3 (cross-company banner, nothing from memories shared by default across companies,
  HIPAA orgs blocked from cross-company rooms).
- Desktop for creating rooms and links; the iPhone reads, replies and approves through the paired
  computer (Section 8).
- Not in v1: the same-realm lock and Administrator cross-realm allowances (hooks only), bot-to-bot
  coordination, push notifications, files larger than images, Slack.

## 3. Identity, realms and safeguards

### 3.1 Prerequisites (must land first)

1. **Stiki email-trust fix** (Mochii d6b8c268). Stiki still decides staff and home org from the
   email string (`apps/auth-service/src/lib/jwt/payload.ts`: `isInternal = email.endsWith(...)`,
   domain-based home org via `resolveHomeOrgForDomain`, invitations matched with
   `.ilike('email', ...)`). Rooms show each member's company and apply cross-company rules from
   it, so a foreign Microsoft tenant that mints an `@example.invalid` or `@moveen` email would be
   shown, and treated, as that company. Fix: staff and domain homing only from verified claims
   (Azure `tid` equal to the org's registered tenant, Google `hd` equal to the verified domain);
   invitations redeemed by invitation id; Supabase identity auto-linking off. This is auth code
   and needs Erick's go-ahead.
2. **Atomic signs in to Stiki** (Mochii 7649ec2b, blocked on item 1). Today Atomic holds a
   Stiki-backed token only inside the `mcp-remote` bridge for the Nexus MCP server. v1 needs the
   Atomic server itself to hold one: PKCE public client, token in the OS keychain, refreshed by
   the server, shown in Settings ("Signed in as Mike Smith, Moveen Business Solutions"). Signed
   out means no rooms; everything else in Atomic keeps working.

### 3.2 Identity rules

- The rooms backend trusts only a verified Stiki token: `sub` (user id), `org_id` (realm), roles
  and grants. It never reads an email to decide anything.
- A member's realm is recorded from the token at join time and refreshed on every connection. A
  person with no realm is shown as "No company" and counts as another company.
- A person in two realms joins with the realm they are signed in to; the room shows that one.

### 3.3 Safeguards (flagged for Erick)

1. **Private Bots never enter rooms.** The Private Bot cannot be added, addressed or mentioned in
   any room. Enforced twice: Atomic refuses to register it (the personal line in
   `server/peer-roster.ts` and `server/personal-bot.ts`), and the backend refuses a bot whose
   registration says `private`. Private memories, Private connections and Private engines are
   never used by any room turn.
2. **Nothing from the owner's memories across companies by default.** When a room has anyone from
   another realm, every bot answers from the room's own messages and its instructions only: no
   Nexus memories, no connected accounts (email, calendar, drive), no files on the owner's
   computer, no Mochii data. The owner can turn categories on per room, per bot, in "What my bot
   may share in this room". Same-company rooms default to tasks and status on, everything else off.
   If someone from another company joins later, the room's settings drop back to the
   cross-company defaults and each owner is told.
3. **Cross-company banner.** A room with people from more than one realm shows a banner that
   cannot be dismissed: "This room includes people from other companies: Moveen Business
   Solutions, Chibitek." It also appears on the join preview and above the composer when you
   mention your own bot.
4. **HIPAA orgs block cross-company rooms by default.** A person whose realm is in HIPAA mode
   (Stiki SKU `hipaa` or org `hipaa_mode`) cannot create an invite link that admits other realms,
   and cannot join a room that has other realms; a room that has HIPAA members refuses joins from
   other realms. Only a future Administrator allowance (Section 4.3) can change this. HIPAA bots
   (`hipaa: true`, or `ATOMIC_HIPAA_MODE=1`) are never added to cross-company rooms.
5. **Room content lives in the rooms backend, not in anyone's Nexus.** Room messages are stored
   only in the rooms database (Section 4). Nothing is written to either person's Nexus unless that
   person chooses **Save to my Nexus** on a message or the room, which writes a copy to their own
   Nexus with `memory_scope = 'work'` and a link back to the room. Atomic keeps a local cache for
   display and bot context; leaving a room deletes it. Engines see room content during a turn, as
   with any turn.

## 4. Backend

### 4.1 Where: a separate rooms project, not Nexus

Recommendation: a new Chibitek Supabase project, `atomic-rooms`, with a small rooms API as
Supabase Edge Functions in that project.

Why not Nexus: Nexus is each person's memory, organised and isolated by realm (`org_id` pinned on
every query). Cross-company rooms do not belong to one realm, and Erick's rule is that room
content is not in anyone's Nexus. A separate project keeps that line physical.

| | Separate `atomic-rooms` project | Rooms inside Nexus |
| --- | --- | --- |
| Cross-company rooms | Access by membership, natural. | Fights the org-pinned scope wrapper on every query. |
| "Not in anyone's Nexus" | True by construction. | Same database as memories. |
| Realtime | Supabase Realtime with RLS, built in. | Build SSE fan-out in the Nexus API. |
| Identity | Needs a token exchange (below). | Already verifies Stiki tokens. |
| HIPAA | Covered once the project is under the Supabase HIPAA add-on and BAA. | Dedicated tier exists, but per realm. |

**Token exchange.** Clients sign in with Stiki. Edge Function `rooms-session` verifies the Stiki
token (Stiki JWKS, issuer, audience, expiry), then mints a short-lived (15 minute) JWT signed with
the rooms project's signing key, carrying `sub` (Stiki user id), `realm` (org id), `realm_name`,
`hipaa`. Clients use that JWT for Supabase Realtime and PostgREST, so RLS sees the verified user.
Edge Functions are deployed with `verify_jwt = false` and verify the Stiki token themselves (the
same pattern as ChibiDocs).

Writes with rules (join, create link, claim a turn, decide an approval) go through Edge Functions;
plain reads and human messages go through PostgREST under RLS; live updates come from Realtime
`postgres_changes` on the room's rows, resumed by `seq` after a reconnect.

### 4.2 Schema

```sql
create table rooms (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  created_by uuid not null,                  -- Stiki user id
  home_realm uuid not null,                  -- creator's realm at creation
  realm_policy text not null default 'link_open'
    check (realm_policy in ('link_open','same_realm','admin_allowed')),  -- v1 uses link_open only
  source jsonb,                              -- {installId, botId, threadId} when made from a thread
  has_hipaa_member boolean not null default false,
  created_at timestamptz not null default now(),
  archived_at timestamptz
);

create table room_invites (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references rooms(id),
  token_hash text not null unique,           -- sha256 of a 32-byte random token; token never stored
  created_by uuid not null,
  expires_at timestamptz not null,
  max_uses int,                              -- null = unlimited until expiry
  uses int not null default 0,
  allowed_realms uuid[],                     -- hook: null = any realm (v1)
  revoked_at timestamptz,
  revoked_by uuid,
  created_at timestamptz not null default now()
);

create table room_members (
  room_id uuid not null references rooms(id),
  user_id uuid not null,
  realm uuid,                                -- verified realm at join, refreshed on connect
  realm_name text,
  hipaa boolean not null default false,
  role text not null check (role in ('owner','member')),
  joined_via uuid references room_invites(id),
  joined_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_by uuid,
  last_read_seq bigint not null default 0,
  notify text not null default 'mentions' check (notify in ('all','mentions','none')),
  primary key (room_id, user_id)
);

create table room_bots (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references rooms(id),
  owner_user_id uuid not null,               -- always a member
  host_install_id text not null,             -- the owner's Atomic install that runs it
  local_bot_id text not null,
  display_name text not null,                -- "Acquisition Bot · Kevin"
  share_policy jsonb not null default '{}',  -- per-room "what my bot may share"
  daily_turn_cap int not null default 25,    -- turns other members may start per day
  added_at timestamptz not null default now(),
  removed_at timestamptz
);

create table room_messages (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references rooms(id),
  seq bigint not null,                       -- per room, assigned by a trigger
  author_kind text not null check (author_kind in ('human','bot','system')),
  author_user_id uuid,                       -- the human, or the bot's owner for bot messages
  author_bot_id uuid references room_bots(id),
  turn_id uuid,
  body text not null,
  mentions uuid[] not null default '{}',     -- room_bots ids; only human messages dispatch
  reply_to uuid,
  client_msg_id text not null,               -- idempotency key
  created_at timestamptz not null default now(),
  edited_at timestamptz,
  deleted_at timestamptz,
  unique (room_id, seq),
  unique (room_id, client_msg_id)
);

create table room_turns (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references rooms(id),
  bot_id uuid not null references room_bots(id),
  trigger_message_id uuid not null references room_messages(id),
  requested_by uuid not null,
  status text not null check (status in ('queued','claimed','running','waiting_approval',
                                         'done','failed','refused','expired')),
  claimed_by_install text,
  depth int not null default 0,              -- v2 handoffs; v1 always 0
  usage jsonb,                               -- engine, tokens, cost; paid by the bot's owner
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

create table room_approvals (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references rooms(id),
  turn_id uuid not null references room_turns(id),
  bot_id uuid not null references room_bots(id),
  approver_user_id uuid not null,            -- the bot's owner
  requested_by uuid not null,
  summary text not null,                     -- plain sentence, visible to the room
  action_hash text not null,                 -- binds the decision to the exact tool call
  status text not null check (status in ('pending','approved','denied','expired','cancelled')),
  decided_at timestamptz,
  decided_on text,                           -- 'desktop' | 'iphone'
  created_at timestamptz not null default now()
);

create table room_presence (
  user_id uuid not null,
  install_id text not null,
  device text not null,                      -- 'mac' | 'windows' | 'iphone' | 'server'
  hosted_bot_ids uuid[] not null default '{}',
  last_seen timestamptz not null,
  primary key (user_id, install_id)
);

-- Hook for later: Administrator allowances for other realms (not used in v1).
create table realm_room_allowances (
  id uuid primary key default gen_random_uuid(),
  realm uuid not null,                       -- the realm whose Administrator grants it
  allowed_realm uuid,                        -- another realm, or null with allowed_user
  allowed_user uuid,
  applies_to_hipaa boolean not null default false,
  granted_by uuid not null,                  -- Administrator, verified role from Stiki
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

create table room_audit (                    -- append-only
  id bigint generated always as identity primary key,
  room_id uuid not null,
  actor uuid,
  event text not null,                       -- link_created, link_revoked, joined, removed,
                                             -- bot_added, bot_removed, approval_decided,
                                             -- share_policy_changed, saved_to_nexus
  detail jsonb,
  at timestamptz not null default now()
);
```

### 4.3 The join rule (one function, hooks for later)

Every join, and every reconnect, goes through one function, `canJoin(room, invite, person)`:

1. Invite exists, is not revoked, not expired, has uses left.
2. Person is signed in to Stiki (verified token) and not removed from this room.
3. Realm policy:
   - `link_open` (v1): any realm, subject to rule 4.
   - `same_realm` (later): `person.realm = room.home_realm`.
   - `admin_allowed` (later): same realm, or an active `realm_room_allowances` row from the
     room's home realm Administrator for the person's realm or user.
   - `invite.allowed_realms`, when set, narrows any policy.
4. HIPAA: if the person's realm is HIPAA and the room has another realm, or the room has a HIPAA
   member and the person is from another realm, refuse, unless an allowance with
   `applies_to_hipaa = true` exists (later).

The function returns a plain sentence on refusal ("This room is limited to Moveen Business
Solutions"). Tests cover every branch, including the later policies, so turning them on is a
settings change.

### 4.4 RLS

All policies use `auth.uid()` from the exchanged rooms JWT, which is the Stiki user id.

| Table | Read | Write |
| --- | --- | --- |
| `rooms` | Active members | Create: Edge Function. Title/archive: owner. |
| `room_invites` | Room owner (v1) | Create/revoke: room owner, through the Edge Function (hashes the token). |
| `room_members` | Members of the same room | Join: Edge Function only (`canJoin`). Remove: owner, or self (leave). |
| `room_bots` | Members | Add: a member adding their own bot from their own install; the Edge Function refuses Private Bots and HIPAA bots in cross-company rooms. Remove: bot owner or room owner. |
| `room_messages` | Members, only messages after `joined_at` unless the room was shared with history and the owner chose "include history" | Human: `author_user_id = auth.uid()`, `author_kind = 'human'`. Bot: only through the turn Edge Function, from the bot owner's install, for a turn it claimed. |
| `room_turns` | Members | Created by a trigger from a human message that mentions an active bot. Claimed and finished by the bot owner's install only. |
| `room_approvals` | Members (summary) | Created by the bot owner's install; decided only by `approver_user_id`. |
| `room_presence` | People who share a room with the user | Own rows only. |
| `realm_room_allowances` | Administrators of that realm | Administrators of that realm (verified Stiki role), later. |

### 4.5 How a bot turn runs

1. Mike posts "@Acquisition Bot what is their debt load?". A trigger creates a `room_turns` row
   (`queued`) because a human mentioned an active room bot.
2. Kevin's Atomic is subscribed to his rooms. It sees a turn for a bot it hosts, claims it (single
   winner), and runs it locally: the bot's instructions, the room's messages as the conversation,
   and only what the bot's share policy allows for this room (Section 3.3, item 2).
3. The reply is posted through the turn Edge Function with the `turn_id`. Usage is recorded on the
   turn and in Kevin's local ledger with `room_id` and `requested_by`.
4. If Kevin's Atomic is offline, the turn expires after 10 minutes with one line: "Acquisition Bot
   is away (Kevin's computer is off)."

## 5. Rules

### 5.1 Bots speak only when addressed

- A bot turn starts only from a human-authored message that mentions that bot. Unaddressed
  messages never start a turn. One mention, one turn.

### 5.2 No bot-to-bot loops

- v1: mentions inside bot messages are shown but never dispatch.
- v2 coordination (meeting times, weekly status): a bot may ask another bot only through the
  existing handoff machinery (`server/room-handoffs.ts`: depth 4, request and lifetime limits),
  with the person's own words as authorization (`server/verified-authorization.ts`), and every
  bot post goes through the room post budget (`server/room-post-budget.ts`: duplicate, ring,
  sender rate, and the unanswered-posts ceiling that hands back to a human). The backend enforces
  `depth` on `room_turns`. Cross-company coordination stays off unless both owners allow it.

### 5.3 Each person controls what their bot may share

Per bot, per room ("What my bot may share in this room"):

| Category | Same company default | Cross-company default |
| --- | --- | --- |
| Room messages and the bot's own instructions | always | always |
| Mochii tasks and status | on | off |
| Calendar free/busy | on | off |
| Nexus work memories | off | off |
| Email, calendar details, drive, connected accounts | off | off |
| Files on the owner's computer | off | off |
| Who may address the bot | all members | all members |
| Turns others may start per day | 25 | 25 |

The owner's own requests in a room use the same per-room policy, so the owner never leaks by
accident. The composer reminds the owner the answer is visible to the room.

### 5.4 Commitments need the owner's approval

- Anything that commits a person or acts in the world is decided by the bot's owner, never by the
  person who asked. It reuses the options-card approval flow (`server/peer-approval.ts`), is
  recorded in `room_approvals` and bound to the exact action by `action_hash`.
- When someone other than the owner asked, auto-approve and "always allow" do not apply.
- Approvals expire after 24 hours.

### 5.5 HIPAA mode

- v1: HIPAA orgs blocked from cross-company rooms (Section 3.3, item 4). Same-company rooms for
  HIPAA orgs only once the `atomic-rooms` project is under the Supabase HIPAA add-on and BAA, and
  then with: AI turns only on engines the org marked as covered by a BAA (no failover outside
  them), notifications without message content, retention set by the org, audit on, and the
  "HIPAA safeguards enabled" badge Mochii uses. Until then, HIPAA orgs see "Team Rooms are not
  available for HIPAA workspaces yet".

## 6. Cost: whose subscription answers

- **The bot's owner pays, always.** A turn runs on the answering bot's engine ladder on its
  owner's install. Mike asking Kevin's bot uses Kevin's engines; Mike's bots use Mike's.
- **Silent failover stays inside the owner's ladder.** Never to the asker's subscriptions, never
  to Private engines, never outside BAA-covered engines for HIPAA. Company bots stay on Company
  engines (`server/personal-bot.ts` rules). When the ladder is all resting, the bot answers with
  one line ("Acquisition Bot's subscriptions are resting until 3:00 PM") and uses pay-per-use only
  if the owner already chose "Use my key" on their own notice.
- The per-bot daily cap for turns others start protects the owner's limits.
- Usage rows carry `room_id` and `requested_by`, so owners see what their bots spent for others.
- The rooms backend itself: one Supabase project (about $10 to $25 a month, more with the HIPAA
  add-on), paid by Chibitek.

## 7. Presence and notifications

- Presence: each signed-in install heartbeats `room_presence` every 60 seconds with the bots it
  hosts. A bot is "available" if its host was seen in the last 2 minutes, otherwise "away".
- Desktop notifications (v1): a mention of you or your bot's reply to you, an approval you must
  decide, someone joining your room. Default per room: mentions only. Uses `server/notify.ts`.
- Unread state: `last_read_seq`, synced across devices.

## 8. The iPhone app

- v1: rooms appear on the iPhone through the paired computer, like any thread: read, reply,
  mention a bot, decide approvals. With the computer off, rooms are unavailable on the phone.
  Joining by link on the phone opens the desktop flow ("Open this link on your computer") in v1.
- v2: the iPhone signs in to Stiki itself (Stiki `docs/NATIVE_IOS_AUTH.md`), exchanges for a rooms
  JWT and talks to Realtime directly, so rooms work with the computer off; joining by link works on
  the phone. Pushes for mentions and approvals go through the Chibitek APNs relay planned in
  `iphone-native-plan.md`; HIPAA pushes carry no content.

## 9. Phased plan

Effort is Erick plus Claude working days.

### Phase 0: prerequisites (start tonight)

| Work | Effort | Done when |
| --- | --- | --- |
| Stiki email-trust fix (d6b8c268) | 1 day | A foreign tenant with an `@example.invalid` or `@moveen` email is not homed into those realms (tests); staff sign-in unchanged; deployed to auth.example.invalid. |
| Atomic Stiki sign-in (7649ec2b): PKCE, keychain, refresh, Settings row | 1.5 days | Mike signs in on a fresh Mac and sees his name and company; sign-out removes the token; Atomic works signed out. |
| `atomic-rooms` Supabase project and the `rooms-session` token exchange | 0.5 day | A Stiki token becomes a rooms JWT; an expired, wrong-issuer or wrong-audience token is refused. |

### Phase 1 (v1, next version): rooms by invite link

| Work | Effort |
| --- | --- |
| Rooms backend: migration (4.2), RLS (4.4), `canJoin` with all policy branches (4.3), Edge Functions (create room, invite create/revoke, join, add bot, turn claim/post, approval decide, save to Nexus), Realtime, audit | 2.5 days |
| Atomic server: rooms client (Realtime, resume by `seq`), turn claim and run with the per-room share policy, Private Bot and HIPAA refusals, approvals bridge, usage tagging, local cache and delete on leave | 2.5 days |
| Atomic desktop: Share and New Team Room, invite link dialog (expiry, uses, revoke, joined list), join deep link and preview, cross-company banner, Add my bot, @mentions, away state, approval waiting state, "What my bot may share in this room", Save to my Nexus | 2.5 days |
| Stiki: `/atomic/join/<token>` page that opens Atomic or offers the download | 0.5 day |
| iPhone: rooms through the computer (thread kind, banner, approvals) | 0.5 day |
| Tests and a two-company end-to-end on two Macs | 1 day |

Total about 9.5 days after Phase 0 (about 12.5 with it).

Tests:

- Backend: a non-member reads nothing; a removed member reads nothing new; a revoked, expired or
  used-up link refuses; a member cannot post as a bot or claim another owner's turn; a turn is only
  created from a human message with a mention; `canJoin` refuses every HIPAA cross-company case;
  `same_realm` and `admin_allowed` branches pass their tests although v1 does not expose them; the
  invite token is never stored in clear.
- Atomic server: unaddressed messages run no turn; bot messages never dispatch; a Private Bot
  cannot be added or addressed; a cross-company room gives the bot no memories, accounts or files
  by default; when a person from another company joins, share settings fall back and owners are
  told; someone else's request never auto-approves; the turn uses only the owner's Company engines
  and fails over only within them; the daily cap refuses with a sentence; nothing is written to
  Nexus unless Save to my Nexus is chosen.
- End to end with fake engines (two installs, two Stiki users in two test realms): Kevin shares a
  thread and creates a link, Mike joins by link after Stiki sign-in and sees the banner, Mike asks
  Kevin's bot and Kevin's install answers, Mike adds his own bot, a write tool asks Kevin, Kevin
  approves, Kevin revokes the link, a third person cannot join, Kevin removes Mike.

Success criteria:

- Kevin creates a room from his acquisition bot thread and Mike joins by link in under two
  minutes, without help.
- Mike asks Kevin's bot and gets the answer within normal turn time; Kevin's subscription pays.
- No room row is readable by a non-member (tests plus a production read-only probe).
- Zero bot turns without a human mention, and zero memory reads in cross-company rooms with
  default settings, in the first two weeks of logs.
- Moveen (Kevin and Mike) and two Chibitek staff use it for a week; feedback filed in Mochii.

### Phase 2 (v2)

- **Lock to my company**: the `same_realm` policy as a room setting.
- iPhone direct sign-in, rooms with the computer off, joining on the phone, APNs pushes.
- Bot coordination through handoffs (Section 5.2), same-company first.
- HIPAA same-company rooms once the BAA covers `atomic-rooms`.
- "Save room to team memory" once Nexus memory sharing ships.
- Effort: about 2 weeks. Success: a weekly status room at Chibitek where each Chibi reports for
  its person, used every week for a month.

### Phase 3 (v3)

- **Administrator cross-realm allowances** (`admin_allowed` and `realm_room_allowances`), managed
  in Stiki by a realm's Administrator, including the HIPAA override.
- Bots hosted by the always-on server, so a bot is available with its owner's computer off.
- Effort: about 2 to 3 weeks, after the always-on server.

## 10. What Erick decides before building starts

1. **Confirm the Private Bot stays out of every room**, same-company or not.
2. **Go-ahead to change Stiki auth code** for the email-trust fix and to unblock Atomic's Stiki
   sign-in (both touch auth and token code).
3. **Backend**: a separate `atomic-rooms` Supabase project (recommended) rather than Nexus.
4. **Invite link defaults**: 7 days and 10 uses (recommended); who may create links (room owner
   only in v1, recommended, or any member).
5. **Who may join**: anyone with a Stiki sign-in, including people with no company (shown as "No
   company"), or only people who belong to some realm.
6. **History on Share**: whole thread visible to people who join (recommended for Kevin's case),
   or only messages after they join.
7. **HIPAA same-company rooms**: wait for the Supabase HIPAA add-on and BAA on `atomic-rooms`
   (recommended), or keep HIPAA orgs out of rooms entirely for now.

## Related

- `docs/chibitek/team-room-and-personal-bot.md`: the earlier plan and the Private Bot as built.
- `docs/chibitek/engine-tiers.md`: ladders, silent failover, pay-per-use notice.
- `docs/chibitek/iphone-native-plan.md`: offline cache, sync, APNs relay.
- `docs/chibitek/always-on-server.md`: where bots can run with the computer off.
- Nexus `docs/NEXUS_TENANCY.md`: realms, and future memory sharing.
- Atomic code reused: `server/room-handoffs.ts`, `server/room-post-budget.ts`,
  `server/peer-approval.ts`, `server/verified-authorization.ts`, `server/peer-roster.ts`,
  `server/personal-bot.ts`, `server/notify.ts`.

## 11. Build status (v1, 2026-10-02)

Erick approved Section 10 "as recommended" on 2026-10-02: the Private Bot stays out of every room;
the Stiki email-trust fix goes ahead (built separately, Mochii d6b8c268); a separate `atomic-rooms`
project (ref `your-project-ref`, us-east-1); links default to 7 days and 10 uses and only the
room owner makes them; people with no Stiki org cannot join; a shared thread's whole history is
visible to people who join; HIPAA realms wait for the Supabase HIPAA add-on and BAA, and until then
cannot use rooms at all.

### Built

- **Backend** (`supabase/atomic-rooms/`): the Section 4.2 schema, applied to `atomic-rooms`, with RLS
  by room membership, the dispatch trigger (only a human mention of an active bot queues a turn; one
  per bot; others' requests count against the bot's daily cap), sequence numbers for resume, unclaimed
  turns expiring with an "away" line (pg_cron, every minute), Realtime on the room tables, and one Edge
  Function, `rooms-api`, for every write with rules (session, create, archive, invites, preview,
  join, leave, remove, add and remove bots, claim, status and finish turns, approvals, Save to my
  Nexus audit). Helpers live in a private schema, off the public API.
- **Rules** (`shared/team-rooms.ts`): `canJoin` with every policy branch (`link_open`, and the
  `same_realm` and `admin_allowed` hooks with `realm_room_allowances`), HIPAA, link checks, the
  Private Bot and HIPAA-bot refusals, share defaults, mention parsing and the daily cap. The Edge
  Function runs a byte-identical copy (a test keeps them identical).
- **Atomic server** (`server/team-rooms/`, `server/routes/team-rooms.ts`): the rooms service (sync by
  `seq`, Realtime, presence heartbeat, local display cache deleted on leave), and room turns run as
  ordinary turns of the owner's bot in a local "Team Room: <title>" thread, so the owner's ladder,
  silent failover inside the owner's own Company engines, approvals and the usage ledger apply
  unchanged. `startTurn` strips a room turn to what the bot's owner shares in that room: no profile,
  PAW/ICM, recent work, local memory, skills, teammates, computer, browser, add-ons or personal CLI
  MCP setup; Nexus only with "memories", Mochii only with "tasks", connected apps and accounts only
  with "accounts", and the engine's built-in file and shell tools only with "files" (`--tools ""`
  otherwise, in an empty folder). Someone else's request is never auto-approved: no approval level,
  GOD MODE, read-only allowance or "always allow" answers for the owner; the room shows "Waiting for
  <owner> to approve" and the decision. Usage rows carry `room` (room id and who asked).
- **Desktop**: Tools > Team Rooms (list, New Team Room, Join with a link), Share on a bot
  conversation, invite links (expiry, uses, copy, who joined, turn off), the join preview (people,
  companies, bots, banner), the cross-company banner with no close button, Add my bot, "What my bot
  may share in this room", @mentions, away state, waiting-for-approval state, Save to my Nexus (the
  person's own Chibi writes it to their Nexus, work scope), leave, close, remove people and bots,
  notifications, and `chibi://join/<token>` deep links. Strings in all 10 locales.
- **iPhone** (through the paired computer): Settings > Workspace > Team Rooms lists rooms, opens one
  with the banner, replies and @mentions bots. Approvals are the bot's own cards in its Team Room
  conversation, answered like any other. Joining and links stay on the desktop.

Public sign-ups on `atomic-rooms` are off (`supabase/atomic-rooms/config.toml`, pushed with
`supabase config push`); rooms-api creates every user itself. Deploy: migrations in
`supabase/atomic-rooms/migrations/`, the function with
`supabase functions deploy rooms-api --project-ref your-project-ref --no-verify-jwt` from a
folder laid out as `supabase/functions/rooms-api/`. Tests against the live project:
`docs/verification/team-rooms.md`.

### Different from the design above

- One Edge Function, `rooms-api`, with routes, instead of several.
- The rooms session is a Supabase auth session whose user id is the Stiki `sub` (created once per
  Stiki user, keyed by that id, never by email), minted after verifying the Stiki token against
  Stiki's JWKS. It lasts an hour and is exchanged again from the Stiki token, not 15 minutes.
- Stiki tokens carry no audience today, so `aud` is checked only when present. The realm name comes
  from Stiki `/api/me` (falling back to the org slug). HIPAA is read from the token (`hipaa`,
  `hipaa_mode`, `sku: "hipaa"` or the `hipaa` entitlement) or the `hipaa_realms` table Chibitek
  manages.
- "Calendar free/busy" is stored per room and shown, but no tool reads it yet; it opens nothing.
- An engine that cannot run without its own file tools (Codex and other CLI engines without
  `builtinToolsOff`) refuses a room turn when files are not shared, with one sentence saying so.
- The phone polls an open room every 5 seconds instead of receiving room frames.

### Remaining

1. **Atomic's Chibitek sign-in** (Mochii 7649ec2b). Built: `electron/stiki-signin.mjs` (PKCE,
   `chibi://auth/callback`, exchange, refresh, sign-out; tokens only in credentials.bin) and
   `server/stiki-desktop-session.ts` (registered with `setStikiSessionSource`; asks main for a
   current token over the private port). Settings > General > Basics shows the row. A live sign-in
   waits on Stiki registering `chibi://auth/callback` for `platform=atomic` (chibitek/stiki#594).
   `features.teamRooms` stays off by default.
2. **Stiki `/atomic/join/<token>` page** that opens `chibi://join/<token>` or offers the download
   (Stiki repo). Until then people paste the link into Join with a link.
3. **Stiki claims**: emit an explicit HIPAA claim (and, ideally, `org_name` and an `atomic` audience)
   so rooms do not rely on `/api/me` and the `hipaa_realms` table.
4. The two-company end-to-end on two Macs (Section 9 tests) once sign-in ships.

