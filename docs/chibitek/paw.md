# PAW (Personal Artificial Workflows): design

Status: design agreed with Erick Grau on 2026-10-02. v1 built for Atomic 0.1.124: see paw-v1.md for what shipped and what is deferred.
Tracked in Mochii (Atomic project): "PAW (Personal AI Workspace): name chosen, trademark search and
design" (7ebe45e8), "Atomic installs the context workspace by default" (d48dc204), "Org-level context
workspace template" (f94438e3).

PAW is Chibitek's workspace for the workflows, skills and AI instructions of people and organizations. It is inspired by, and credits,
the Interpretable Context Methodology by Van Clief and McDermott; PAW is Chibitek's own
implementation and name. Existing `~/workspace/ICM` folders keep working.

## What PAW keeps from the Interpretable Context Methodology

- The folders are the system: plain markdown any AI tool can read (Atomic, Claude Code, Codex,
  Gemini, Cursor).
- Layered loading: an agent reads only what the job needs.
- A living document that is kept current.

## What PAW adds

1. **Three stacked layers:** organization, department, person. Everyone sees one merged view.
2. **Ownership and locks:** every folder has an owner; organization files are read-only for staff.
3. **Suggestions with approval:** people and bots propose changes; the owner approves.
4. **Sync:** Nexus is the source of truth, with automatic version history in a private GitHub repo.
5. **Department skills:** joining a department brings its skills, templates and voice.
6. **Freshness:** each file has an owner and a reviewed-on date; stale files are flagged.
7. **Smart loading:** a manifest says what to load for each kind of job.

## Layout

```
~/workspace/PAW/
├── org/                 Organization layer (Administrators own; synced; read-only for staff)
│   ├── company.md       who we are, services, mission, rules (no secrets)
│   ├── brand/           logos, colors, fonts, voice and tone, boilerplate, Chibi brand rules
│   ├── marketing/       positioning, message house, campaigns, approved claims, competitors
│   ├── policies/        security, AI use, HIPAA, approvals, what bots may do
│   ├── clients/         client profiles, scoped by role
│   ├── glossary.md      company and product terms
│   └── tools.md         approved apps, engines, connectors
├── departments/         Department packs (department owner; synced)
│   └── <department>/    CONTEXT.md (how the team works, SOPs), skills/, templates/, voice.md
├── me/                  Personal layer (the person; backed up to Nexus under their identity)
│   ├── about-me.md      role, goals, preferences (from the setup interview)
│   ├── projects/        mirrors the person's Mochii projects
│   └── personal/        Private Bot context; never synced to the company
└── paw.yaml             manifest: layers, owners, load rules, reviewed-on dates, sync source
```

`~/repos/` stays the standard place for code for everyone.

### Merge rules

- Order: organization, then the person's department(s), then the person.
- The closer layer wins only where the manifest allows it. Policies can never be overridden.
- `personal/` is never merged into company views and never used by company bots.

## Ownership (Chibitek, decided 2026-10-02)

- Erick Grau owns the organization layer and every department pack for now. Ownership can be
  delegated per department later (for example Service Desk, Back Office, Development, Creative,
  Sales and Marketing).

## Suggestions and approval (decided: staff may suggest, owner approves)

Recommended flow, using Mochii as the review queue:

1. A person (or a bot on their behalf) edits a locked file in Atomic, or a bot notices something
   out of date. Atomic does not change the file; it creates a **PAW change request**.
2. The change request becomes a Mochii task in a "PAW changes" section, assigned to the file's
   owner, with the file path, the proposed text as a readable diff, who asked and why.
3. The owner approves or declines from Mochii, or with one tap from the Mochii notification or a
   Slack message (Approve / Decline / Open). Chibi can summarize a batch: "3 PAW changes waiting".
4. On approval, Nexus updates the file, every Mac picks it up within minutes, and a commit lands
   in the private GitHub history with the approver and the Mochii task link. On decline, the task
   closes with the reason.

Why Mochii rather than GitHub pull requests: non-technical owners can review in the app they
already use, it keeps the audit trail with the rest of the work, and it fits the rule that all work
is tracked in Mochii. GitHub stays the version history, not the review tool.

Small personal-layer edits never need approval.

## Sync and history (decided: Nexus plus automatic private GitHub history)

- **Source of truth:** Nexus stores the organization and department layers per organization, and
  each person's layer under their own identity.
- **On each Mac:** Atomic keeps `~/workspace/PAW` in sync (read-only files for locked layers),
  works offline from the last copy, and pushes personal edits back.
- **History:** every approved change is committed automatically to a private GitHub repository per
  organization (for Chibitek, a private repo in the chibitek org), so any file can be compared or
  restored to an earlier version.
- **No secrets:** PAW never holds passwords or keys, only pointers (for example "in 1Password").
  The sync rejects files that look like secrets (the same scanner used before release).
- **HIPAA:** patient data never goes into PAW; HIPAA mode blocks it.

## On the iPhone and iPad

Settings > PAW in the companion app (`ios/App/PawView.swift`,
`ios/Sources/CompanionCore/Paw.swift`) shows the same status rows as the
desktop, edits About me, runs the setup interview, sends "Suggest a change"
(filed for review exactly as on the desktop) and syncs, all through the paired
computer (`GET /api/paw`, `PUT /api/paw/interview`, `PUT /api/paw/about-me`,
`GET /api/paw/suggestable`, `POST /api/paw/suggestions`, `POST /api/paw/sync`
in `companion/src/routes.ts`). Opening the folder stays on the computer, and
the phone keeps no copy of the workspace.

## Setup interview (new installs)

The setup wizard asks a few plain questions (who you are, role, department, goals, how you like to
work), creates `~/workspace/PAW` and `~/repos`, fills `me/about-me.md`, and joins the person's
department pack. For Chibitek staff the organization layer is Chibitek's. For other organizations
an Administrator setting chooses the template.

## Migration from Erick's legacy PAW folder

Erick's current `~/workspace/ICM` becomes the source for Chibitek's organization layer and his own
personal layer. Nothing is deleted; the old path keeps working, and Atomic reads PAW first and the legacy folder
second until the move is complete.
