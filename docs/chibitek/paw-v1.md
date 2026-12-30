# PAW (Personal Artificial Workflows) v1 (Atomic 0.1.124)

What the first version of PAW does, how to run it, and what is left for
later. The design is `paw.md`. PAW is inspired by, and credits, the Interpretable Context
Methodology by Van Clief and McDermott.

Code: `server/paw/` (manifest, templates, workspace, loader, change requests, sync, service),
`shared/paw.ts`, `src/components/PawSettings.tsx`, `src/components/setup/steps/AboutYouStep.tsx`,
`scripts/paw-history.mjs`.

## What v1 does

| Area | v1 |
|---|---|
| Layout | Atomic creates `~/workspace/PAW/` (Windows: `%USERPROFILE%\workspace\PAW`) with `org/`, `departments/<id>/`, `me/` (`projects/`, `personal/`) and `paw.yaml`, plus `~/repos/`, on first start. Nobody picks or builds a folder. Existing files are never overwritten. |
| Interview | Setup wizard step 2 ("About you"): role, department, company, goals, working style. Writes `me/about-me.md` and joins the department pack. Skip for now still creates PAW. Settings > General > PAW has Edit about me. |
| Templates | Chibitek staff (read from the chieOS sign-in or a managed Chibitek Google account; the wizard asks nobody where they work) get the `chibitek` template: departments, owners, load rules and the brand rules. Everyone else gets `empty`. MDM `PawTemplate` (`empty`, `chibitek` or an https URL) wins. Chibitek's full organization layer is never bundled in the app; it syncs in. |
| Old setup form | Removed from the wizard, Settings and the empty chat. An existing `~/workspace/ICM` is still read (after PAW) and never changed. |
| Loading | Each turn gets a "Shared context (PAW)" section before the legacy PAW folder section. Order: organization, department(s), the person. Policies (`paw.yaml` `policies`) load first and can never be overridden. Load rules add files when their words appear in the request (for example "sales email" adds brand, sales voice and sales templates). Whole files load until the token budget (default 6,000) is spent; the rest are listed by path. Cloud runs get no PAW section. |
| Private Bot | Reads only `me/about-me.md` and `me/personal/`. Company bots never see `me/personal/` and are told not to open it. |
| Locks | `org/`, `departments/` and `paw.yaml` are read-only on disk for everyone except their owner (matched by the email in Settings > Profile). |
| Change requests | A locked-file edit (drift from the last synced copy) or a proposal in `me/proposals/` (first lines `paw-change: <path>` and `why: <reason>`, a blank line, then the full text) becomes a PAW change request. The edited file is put back. Every 5 minutes Atomic asks Chibi to file queued requests as Mochii tasks in the Atomic project's "PAW changes" section (Chibi has the Mochii MCP server; Atomic holds no Mochii credentials). A request that cannot be filed stays queued. Text that looks like a password or key is refused. |
| Sync | Nexus is the default sync source (`paw.yaml` `sync.source: nexus`; no flag needed). Shared layers (`paw.yaml`, `org/` and the joined departments) pull from Nexus and are locked again. The person's own files sync both ways: `me/` (never `me/personal/`) plus user-scoped bot folders such as `developer/`, `handoffs/` and `chief-of-staff/`; when a file changed on two computers, both versions are kept. A local change to those files is written through to Nexus 2 s after the last write. Atomic pulls on startup, every 60 s, when the window comes back into focus (at most once every 15 s) and on Sync now. An explicit `sync.source: local` still uses a folder (`sync.localSource`, or `config.paw.localSource`). A `paw.yaml` still on the old local default (`~/workspace/PAW-seed/chibitek`, folder missing) moves to Nexus on sync; a custom local folder that exists is kept. |
| Freshness | `paw.yaml` `files.<path>.reviewed`. The Primary Bot pre-check lists company files the person owns that were not reviewed in 90 days (or never) in Chibi's check-in. It never starts a model turn for them (zero tokens). |
| History | `pnpm paw:history --approver "<name>" --task <Mochii task URL> --message "<what changed>"` commits the approved copy to the private repo (default `chibitek/paw-chibitek`). `--dry-run` shows the change. |

## paw.yaml

```yaml
version: 1
organization: { name: Chibitek, template: chibitek }
owners:
  org: support@example.invalid
  departments: { service-desk: support@example.invalid, ... }
departments:
  - { id: service-desk, name: Service Desk }
policies: [org/policies/**, org/brand/brand-rules.md]   # never overridden
overridable: [voice.md]                                 # closer layer wins
budget: { tokens: 6000 }
load:
  - job: default                                        # always applies
    files: [org/company.md, org/policies/**, "departments/{department}/CONTEXT.md", me/about-me.md]
  - job: sales-email
    match: [sales email, prospect, outreach]
    files: [org/brand/**, departments/sales-and-marketing/voice.md, departments/sales-and-marketing/templates/**]
files:
  org/company.md: { owner: support@example.invalid, reviewed: 2026-10-02 }
sync:
  source: nexus                                         # default; local uses localSource
  localSource: ~/workspace/PAW-seed/chibitek
  history: { repo: chibitek/paw-chibitek }
```

## Approving a change (manual in v1)

1. Open the task in Mochii (Atomic project, "PAW changes"). It has the file, a diff, who asked,
   why, and the full proposed text.
2. Approve: put the proposed text into the organization source (the folder in `sync.localSource`,
   for Chibitek `~/workspace/PAW-seed/chibitek`), update the file's `reviewed` date in `paw.yaml`,
   then run `pnpm paw:history --approver "Erick Grau" --task <task URL> --message "<summary>"`.
   Every computer picks the change up on its next sync. Close the task.
3. Decline: close the task with the reason.

## Erick's one-time steps

- Review the Chibitek seed in `paw-seed/chibitek/` (this PR). Confirm the slogan wording and the
  items marked "Erick to fill in" or "Erick to confirm". Then copy it to
  `~/workspace/PAW-seed/chibitek`, or set another folder in `config.paw.localSource`, only if
  this computer should sync from a local folder (`sync.source: local`). Nexus is the default.
- Create the private repo `chibitek/paw-chibitek` on GitHub (empty, private). Atomic never creates
  it.

## Deferred (not in v1)

- Nexus sync is now on by default (see Sync above; `server/paw/nexus-sync.ts`, against the
  `paw_pull` and `paw_push` tools in chibitek/nexus `src/paw`). Still missing: a way for an
  Administrator to publish the organization and department layers to Nexus from Atomic, PAW files
  as searchable Nexus memories, and loading by relevance.
- One-tap Approve / Decline (Mochii notification or Slack), applying an approved change
  automatically, and the automatic history commit on approval.
- Chibi's "N PAW changes waiting" summary for owners.
- Delegating department ownership to other people (the manifest supports it; only the UI is missing).
- `me/projects/` mirroring the person's Mochii projects.
- HIPAA-mode blocking of patient data in PAW (the secret check is in; a patient-data check is not).
- Moving Erick's own `~/workspace/ICM` into his `me/` layer. That folder keeps working as a legacy source.
