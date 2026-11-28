# Always-on Atomic server (scaffold)

A later phase: one always-on machine (a Linux VPS, or the office Mac mini)
that several Chibitek people sign in to, each with their own bots and their
own virtual computers, so routines, Slack jobs and the iPhone keep working
with everyone's laptop closed. This document records what already exists,
what is missing, and the steps. Nothing here is built yet.

## What already exists

Most of the server side comes from upstream OpenMausBot and works today.

| Piece | Where | What it gives us |
|-------|-------|------------------|
| Headless server | `chibi serve` (`server/cli.ts`), root `Dockerfile` (`node dist-server/index.js`, `HOME=/data`), `deploy/docker-compose.yml` with Caddy | The harness runs without Electron, on loopback, with TLS at the edge |
| Service units | `chibi service install` (`server/service-unit.ts`) | systemd on Linux; a launchd LaunchAgent on macOS (`gui/<uid>`, so it runs only while that user is logged in) |
| Fleet mode | `chibi fleet init / create / suspend / resume / delete / upgrade` (`server/fleet.ts`, `fleet-cli.ts`, `fleet-agent.ts`) | Many workspaces on one Linux host. Each is its own Unix user `omb-<slug>`, its own data folder and loopback ports, and its own `<slug>.<domain>` site in the system Caddy. systemd hardening (`ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`, `NoNewPrivileges`), an nftables fence between workspaces, and an audit log at `/var/log/openmausbot/fleet.jsonl` |
| Sign-in | `OMB_SIGNIN_EMAILS` (Administrators), `OMB_SIGNIN_MEMBER_EMAILS` (members), People settings, per-bot visibility (`docs/self-hosting.md`) | Several people in one workspace, with roles |
| Virtual computers | `docs/byo-vps.md` | Each bot gets a hardened desktop container on a Docker host reached over SSH, no published ports, noVNC tunnelled to loopback |
| Desktop to server | `docs/desktop-companion.md` | A desktop app can act as a client of a remote host through the companion (default-deny routes, response scrubbing) |
| Webhook ingress | `server/webhook-ingress.ts`, `OMB_WEBHOOK_PUBLIC_URL` | Public webhook URLs, which the imported Slack jobs need |

## What is missing

1. **Fleet mode is Linux only.** It relies on systemd, nftables and
   `useradd`. On a Mac mini there is one workspace under a LaunchAgent, which
   needs a logged-in user; there is no LaunchDaemon option.
2. **No per-person isolation inside a workspace.** Members of one workspace
   share one OS user, one `HOME`, one engine sign-in and one `~/.atomic`.
   `docs/self-hosting.md` warns that shared Full access lets any member act
   through a bot's shell. Per-person privacy means one workspace per person.
3. **The Atomic Engine is not set up on a server.** Nothing sets
   `ATOMIC_HOME`; the engine finds `~/.atomic` from `HOME` (so, under fleet
   mode, one per workspace, each signed in separately). The `atomic` CLI is
   not in the images: the Dockerfile's `ENGINES` argument installs npm
   packages only.
4. **Subscription engines on a server.** Claude, Codex and Grok sign-ins are
   per workspace and per person. Each person signs in to their own
   subscriptions inside their workspace; there is no shared team sign-in, and
   sharing one person's subscription across people is not what those plans
   allow.
5. **Naming drift.** `DATA_DIR` defaults to `~/.atomic-app`, while the
   Dockerfile and docs still say `~/.openmausbot` and `OMB_DATA_DIR`; fleet
   unit comments say `chibi fleet` where the docs say `openmausbot fleet`;
   `package.json` has no `bin` entry for `chibi`.
6. **One host only.** Fleet mode has no way to register several servers.
7. **The phone does not know about a server.** It pairs with desktops; pairing
   with a fleet workspace and preferring it over the Mac is part of the iPhone
   plan (`iphone-native-plan.md`).
8. **Moving from a Mac.** There is no "move this workspace to the server"
   step. Team backups (`server/team-backup.ts`) carry bots, memory and
   routines, which is most of it; engine sign-ins and connected apps are
   redone on the server.

## Recommendation

A Linux VPS in fleet mode, one workspace per person (`erick`, and one per
teammate), each at `<slug>.<domain>` on a Chibitek domain Erick picks, with Tailscale for private
access and Caddy for the public webhook address. Postgres, if a later feature
needs it, is cloud Supabase; the harness itself keeps its data in files. The
office Mac mini is the fallback: one workspace, after the LaunchDaemon work in
step 3.

## Steps

1. Tidy the naming (item 5) so the docs, Dockerfile and CLI all say Atomic,
   `chibi` and `~/.atomic-app`.
2. Add the `atomic` CLI to the server image and set `ATOMIC_HOME` per
   workspace, so each has its own Atomic Engine home.
3. Mac mini only: a `chibi service install --system` LaunchDaemon that runs as
   a dedicated user without a login session.
4. Provision the VPS (Erick chooses the provider), install Caddy and
   Tailscale, then `chibi fleet init`.
5. `chibi fleet create erick` and one workspace per teammate, with their
   sign-in email.
6. Each person signs in to their engines in their workspace and connects
   their apps; Mochii and Nexus come pre-configured.
7. Move Erick's bots: export a team backup from the Mac, import it into the
   `erick` workspace, then run the Grok Bot import there if it was not
   imported on the Mac.
8. Point the Slack workflows at the workspace's public webhook URLs.
9. Pair the iPhone with the workspace (after the iPhone plan's server mode).
10. Watch a week of routines through the fleet audit log and the Routines run
    history before retiring the Mac as the runner.

Each step that deploys or spends money waits for Erick's go-ahead.
