# Invited Channels

This is the cross-install Channels tab, separate from the local bot group chats
covered by `channels.md` and from legacy Team Rooms.

## Implemented path

A signed-in person creates a Channel and shares an expiring invite link. The
join preview is bound to the exact link that is joined. Each member may add
only their local built-in primary Chibi. Atomic enrolls a P-256 installation
key against the member's own live Stiki session and the immutable local primary
bot ID. Names do not establish identity.

The desktop sends a fresh signature for admission, turn claim, running status,
reply and approval requests. The edge function verifies it with Stiki each time
and compares owner, installation, key, primary bot, role and audience. A failed
status verification prevents local execution. Tokens are forwarded transiently,
never stored in room records. Stiki consumes challenges and nonces.

The key is in the app data directory's `channel-identity` folder, with directory
mode 0700 and file mode 0600 on systems supporting POSIX permissions. Workspace
backups exclude it and preserve the destination's identity during restore. It
proves key possession, not that the executable is unchanged. Revoked bindings
are refused and are never silently replaced.

Channels suppress private history imports and all capability-sharing flags,
including flags already stored in the database. Specialists cannot join.
Private specialist delegation and assigned repositories are not enabled in this
candidate. Do not describe their absence as verified permission enforcement.

## Local verification

```sh
pnpm lint
pnpm build
pnpm test
DENO_NO_PACKAGE_JSON=1 deno check --no-config --no-lock --node-modules-dir=none supabase/atomic-rooms/functions/rooms-api/index.ts
node --experimental-strip-types scripts/control-omb.ts launch
```

Use the printed isolated fixture URL with `control-omb doctor`. This proves
startup only; it is not a live cross-install Channel acceptance test.

`server/team-rooms/installation.test.ts` verifies the exact Stiki signing texts,
fresh nonces, revoked bindings, changed primary bots and sign-out.
`server/team-rooms/channel-identity.test.ts` checks the edge identity boundary.
`server/team-rooms/team-rooms.test.ts` exercises create/add/claim/status/reply and confirms a
separate proof for each write, using the existing room backend test double.
The backup regression checks key exclusion and destination preservation.

## Before live acceptance

Production deployment and migrations require Erick's explicit deployment
approval. Merging does not complete these steps:

1. Deploy the merged Stiki installation routes and their device-key and Atomic
   installation migrations, with the mirrored migration checks passing.
2. Apply `20261118010000_channel_bot_identity.sql` to atomic-rooms, then deploy
   rooms-api. Verify the deployed function version and updated time.
3. Release the Atomic desktop containing enrollment/signing and the Channels UI.
4. With two real consenting signed-in people on separate installations, create,
   invite, preview, join, add each primary Chibi, mention and receive replies.
5. Verify invite expiry/revocation, member removal, installation revocation,
   sign-out, and specialist rejection. Check that no private conversation or
   capability metadata appears in the other person's room.
6. Run the SQL constraints and RLS checks against an approved cloud test target.
   Local test doubles do not establish trigger or RLS behavior.

The broader feature goal also requires private specialist delegation and
per-person repository assignment enforcement. The Nexus permission tool is a
prerequisite, not evidence that Atomic has integrated that workflow.

## Repository permission preflight (completion branch)

`POST rooms-api/repositories/check` accepts `{room_id, repository, stiki_token}`.
It requires current Channel membership and a Stiki subject matching the rooms
caller, then calls Nexus `github_repo_permission` at the fixed official MCP URL.
It requires the returned person and repository to match, with both pull and push
permissions true. Redirects, tool errors, malformed or oversized responses and
missing personal connections fail closed. No token or permission result is stored.

This read-only endpoint does not assign a repository, authorize later work or
establish that other members can access it. Assignment UI/storage, member-by-member
checks and revocation enforcement remain required. The tests cover the identity
and repository boundaries and both JSON and SSE Nexus responses; live Nexus
compatibility still needs deployment acceptance.
