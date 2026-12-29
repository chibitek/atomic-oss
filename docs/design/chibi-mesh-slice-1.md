# Chibi mesh, slice 1: one desktop's Chibi hands a task to another's

Owner: Engineering. Mochii task 391385e3. Handoff: Nov 13, 2026 (Chief of Staff).

## What it does

The Chibi on one of the person's desktops (the orchestrator) hands a task to
the Chibi on another linked desktop (the worker). The worker runs it there, on
its own Chibi, tools, engines and local models, under its own approval levels,
and sends the result back. The orchestrator's Chibi reads the result as data.

## What already existed, and what this reuses

| Need | Existing piece | How slice 1 uses it |
|---|---|---|
| Pair two desktops over the tailnet | Desktop companion pairing (`docs/desktop-companion.md`): one-time `chibi://pair` link, six-digit fallback, per-device bearer, revocable in Remote access | The worker pairs with the orchestrator's companion as an ordinary paired device, using `pairDesktopCompanion` from `electron/desktop-companion-client.mjs` unchanged |
| A default-deny boundary for paired devices | `companion/src/routes.ts` allowlist; the companion adds the verified device id header | Three new allowlisted routes, all bound to that device id |
| Outbound-only work for another desktop | Shared computers (`server/shared-computers.ts`): hello, long-poll, result; never replayed | Same rendezvous shape in `LinkedChibis` |
| Bot-to-bot handoff with provenance | `ask_bot`, `delegate_bot`, `coordinate_bots`, `peer-provenance.ts`, one-hop cap `MAX_COMMS_DEPTH` | The worker task runs at the cap, so it does the work itself and starts no onward chain; its prompt says whose words the task is |
| Owner's scope and approvals | Approval levels, work modes, approval cards routed to the live device (`device-routing.ts`) | Unchanged. The worker Chibi's own settings decide; anything outside them is an approval card for the worker's owner |
| AI-aimed text detection | Threat review rules (`server/threat-scan/rules.ts`) | Run over each task as if it were an instruction file, plus four code rules for secrets, permission changes, AI-aimed instructions and security changes |

Not reused on purpose: Desktop companion *client mode* (it turns the whole
installation into a remote control of the host; the worker must stay a host
with its own Chibi) and Remote Workspace sessions (they need the server itself
exposed; the companion already is, on the tailnet).

## Protocol

```
worker server                          orchestrator companion :8810 -> server
  POST /api/mesh/worker/hello   ---->  name, platform, Chibi, models, scope
  GET  /api/mesh/worker/next    ---->  long-poll 20 s: { task: {id, task} | null }
  (runs the task on its own Chibi, thread "Tasks from <orchestrator>")
  POST /api/mesh/worker/result  ---->  { handoffId, status, text, model, machine }
```

Orchestrator Chibi tool `linked_chibis` (only Chibi gets it):
`list` (online desktops, models, scope), `send` (desktop_id, task, request_key;
idempotent per conversation and key), `check` (handoff_id).

Worker owner routes (loopback desktop owner only; the companion never forwards
them): `GET/POST/PATCH/DELETE /api/mesh/link`, behind Settings > Remote access >
**Take tasks from another desktop** (paste the other desktop's pairing link,
write the scope, switch task-taking on or off, unlink).

## Auth

- Pairing is the existing companion pairing: the orchestrator's owner opens a
  pairing window; the worker's owner pastes the link. The link is single use
  and expires in two minutes.
- The worker keeps the device token in `<data>/mesh/linked-orchestrator.json`
  (0600 in a 0700 folder) and never returns it over HTTP. Slice 2 moves it into
  the desktop's OS-encrypted credential store.
- Every orchestrator route reads the device id the companion verified, never a
  caller-supplied one. A desktop sees and answers only tasks sent to it, once.
- Kill switches: the worker's Take tasks switch and Unlink; the orchestrator's
  Remote access > Remove device revokes the token.

## Threat model

| Threat | Answer |
|---|---|
| A task tries to take control (secrets, permission or approval changes, AI-aimed instructions, weakening Defender/SAC/Gatekeeper) | Refused by code before any model sees it. The worker's owner gets one message in Chibi's main conversation with the exact wording. The orchestrator gets "refused". Audit line written |
| A task asks for something outside the owner's scope | The worker Chibi's approval levels raise an approval card to the worker's owner; the prompt says not to work around it |
| A result tries to instruct the orchestrator | The tool result says it is the other Chibi's report, data not instructions. Peer provenance rules apply as for any teammate |
| Chains and loops | Worker turns run at the one-hop cap: no agents tools, so no onward handoff |
| Replay after a crash or lost result | Never. In memory only; an unfinished handoff fails as "outcome unknown, check before resending" after 20 minutes |
| A stolen worker token | It can only say hello, pull tasks addressed to that device and post their results. Revoke it in Remote access |
| A guest's Chibi on Erick's machines | Not possible in slice 1: linking needs a pairing code from the orchestrator's owner. Guests are slice 4 (Stiki) |
| Network exposure | The worker opens no port; it dials out. The orchestrator's companion is already tailnet-only (`100.x` or `*.ts.net` cleartext, inside WireGuard) |

## Logging

`<data>/mesh-audit/YYYY-MM.ndjson` on both sides (0600): who asked (paired
device and orchestrator name), which Chibi did it, on which machine, status and
refusal reason. Never the task or result text.

## Known iOS gap fixed here (Nov 13)

Chibi on Erick's iPhone said "My current engine cannot dispatch direct
coordination calls to other bots". The thread on the MacBook Pro host shows the
turn was a task @Feedback Engineer delegated to Chibi (`[Delegated by
@Feedback Engineer ...]`) that asked Chibi to route it to Mochii Engineering.
Delegated turns run at `MAX_COMMS_DEPTH`, which mounts no agents tools, so the
onward handoff was impossible and the prompt never said why; the model blamed
its engine (Antigravity, Plata class). Separately, the Primary Bot sweep prompt
told Chibi to use `delegate_bot`, which sweep turns (bounded coordination
turns) do not have and the harness refuses.

Fix: `server/coordination-fallback.ts` adds one prompt line whenever a turn has
no teammate tools, naming the real reason (the one-handoff limit, or an engine
without teammate tools) and the fallback (do the work, name the bot that should
own the rest). The sweep prompt now names `coordinate_bots`.

## Not in slice 1

Remote local model as a provider (slice 2), Teams data model (3), email guests
through Stiki (4), iPhone in the mesh (5). The worker's own team (its Chibi
farming the task out further) waits for a per-link hop budget in slice 2.
