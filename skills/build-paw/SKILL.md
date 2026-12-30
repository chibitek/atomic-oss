---
name: build-paw
description: >-
  Use when setting up a PAW (Personal Artificial Workflows) workspace on the user's machine, when
  PAW files are empty or missing, or whenever the user shares a new lasting fact,
  preference, rule, tool, team, or project that should be saved into PAW. The
  agent MUST interview the user (plain questions, small groups), write answers
  into the matching PAW files, confirm before saving locked policies, and keep
  PAW updated going forward. Never store secrets or customer PII.
---
# Build PAW (Personal Artificial Workflows): interview, write, keep updated

Atomic already creates `~/workspace/PAW` (under the home folder as `workspace/PAW` on
Windows too; Node path joining handles the separator) from its empty template when needed. Prefer filling that tree from
interview answers. The bundled `paw-skeleton/` next to this skill is the shape
to match when a file is still missing. Use Atomic's confirm-before-write helpers
for locked policy files under `org/policies/`.


PAW is a plain-markdown context workspace any AI tool can read (Claude Code, Claude Desktop, Cursor, Codex, Gemini, and similar). It is inspired by the Interpretable Context Methodology by Van Clief and McDermott.

**This skill is not a manual fill-in form.** You (the LLM) MUST run the interview yourself, write the answers into PAW, and keep doing so as the user shares new lasting facts.

A ready skeleton lives next to this pack in `paw-skeleton/`. Prefer copying it, then filling it from interview answers.

## Plain language first

Many people who run this are not technical. Unless the person clearly is, explain each idea in
plain words the first time it comes up, one idea at a time:

- *PAW* is "one folder for your workflows, skills and AI instructions that every AI tool can read, so you never
  explain yourself twice."
- *A team pack* is "a labeled drawer for one kind of work."
- *A pointer* is "a sticky note on each app that says the full instructions are over here."

Check they are following before moving on. If they are not, try a different comparison or do the
step for them and say what you did. Skip the comparisons and move faster once they show they are
technical. Give paths for their computer: never hand a Windows user `~/` paths untranslated.

## Before you start: one builder, one layout

This is the only PAW builder. It also answers the older names (`paw-workspace-builder`,
`icm-workspace-builder`, "set up my AI context"). Whatever the request was called, build the
layout below and no other: no numbered stage folders, no second set of root files.

Check what you can reach before promising anything:

- **You can read and write the person's files:** fill `~/workspace/PAW` directly.
- **You cannot reach their files** (a chat with no file access): build the same tree in your own
  workspace, package it as a zip download, and walk them through unzipping it to `workspace/PAW`
  in their home folder. Never say you saved something to their computer unless you did.

If you can reach files, offer a quick look around first so you ask fewer questions: project
folders they point you to (READMEs, folder names, notes) and anything you already remember about
them. Say what you cannot see (history inside other apps). Skip anything that looks like a secret
(`.env` files, key files). Play back what you found and let them correct it. If they would rather
just talk, skip the look.

## Standing rules (all phases)

- Ask questions yourself. Do not tell the user to "go edit the files" as the primary path.
- Ask **3 to 5 plain-language questions per turn**. One small group at a time. Every question is skippable ("skip" or "later" is fine).
- **Never ask for passwords, API keys, tokens, certificates, or customer PII** (no individual client names, emails, phone numbers, account numbers, or health data). Market and customer *type* is fine ("restaurants in NJ", "creative agencies").
- If the user offers a secret, refuse to store it. Point them to a password manager by name only.
- Also keep out: bank, card, tax and government ID numbers; health, legal or HR details about anyone; private details about family beyond what the user wants every AI to know. Say why in one sentence and where it belongs instead.
- Tell the user once, early: "Anything in here, every AI you connect can see. So we keep it to how you work, not your secrets." If they sync or back up the folder, that copy must stay private.
- Show what you will write and where. Save after a clear yes. For files under `org/policies/` (locked), require an **explicit** yes for that file.
- `me/personal/` stays private. Company-scoped agents must not open it.
- Append every accepted update to `me/CHANGELOG.md` with the date (America/New_York label when known) and a one-line summary.

## Goal layout

```
~/workspace/PAW/
├── paw.yaml
├── CLAUDE.md
├── AGENTS.md
├── CONTEXT.md
├── org/
│   ├── company.md
│   ├── glossary.md
│   ├── tools.md
│   ├── brand/voice.md
│   ├── marketing/positioning.md
│   └── policies/ai-use.md, engineering.md, secrets.md
├── departments/<team>/CONTEXT.md, voice.md, skills/, templates/
└── me/about-me.md, CHANGELOG.md, projects/, personal/
```

---

## Phase 1: Interview (mandatory when PAW is new, empty, or sparse)

Run this before relying on PAW. Cover the topics below across several turns. Adapt wording to the user. Skip anything they decline.

### How to interview

1. Open with one short sentence: you will ask a few questions so their assistants remember how they work, and they can skip any question.
2. Ask group A, wait for answers, then group B, and so on.
   When you reach teams and kinds of work, offer the role quick-pick in `references/roles.md`
   (Developer, Researcher, Accounting, Marketing, Video, Sales, Support, Legal, HR, Design,
   Writing, Administration). For each role they pick, ask that role's follow-ups and seed its
   team pack from that row. A role shapes the questions, never whose facts go in the files.
3. After each group, restate what you heard in one or two lines and map it to the target files (do not write yet until Phase 2, unless they already confirmed a single correction mid-flow).
4. When coverage is enough for a useful first PAW (at least: name/role, company, one team or "just me", tools, personal goals, and at least one hard rule), move to Phase 2. You can fill gaps later in Phase 3.

### Question groups (3 to 5 per turn)

**Group A · You**
1. What name should assistants use for you?
2. What is your role or title?
3. What are your main goals for the next few months?
4. How do you like assistants to work with you (short answers, draft first, ask before acting, and so on)?
5. What should assistants never do?

→ `me/about-me.md`; never-do also seeds `org/policies/ai-use.md` and `CLAUDE.md` / `AGENTS.md` notes.

**Group B · Company**
1. What is the company or project name?
2. What do you sell or offer, in plain words?
3. Who do you serve (market or customer type only, no client names)?
4. What is the mission in one or two sentences?
5. What hard rules must everyone (and every assistant) follow?

→ `paw.yaml` `organization.name` and `owners.org` (ask for an email only if they want it as owner contact; never require it); `org/company.md`; mission/rules also touch `org/marketing/positioning.md` when relevant.

**Group C · Teams**
1. What teams or departments exist (or is it just you)?
2. For each team, what do they own day to day?
3. Who owns each team pack for approvals (name or "me")?
4. Any team-specific writing voice?

→ `paw.yaml` `departments` and `owners.departments`; `departments/<team>/CONTEXT.md`; `departments/<team>/voice.md`.

**Group D · Tools and systems**
1. Which tools and systems do you use daily (names only)?
2. Which ones are approved for assistants to talk about or call?
3. Any tool assistants must not touch?

→ `org/tools.md`; optional notes in `org/policies/ai-use.md`.

**Group E · Voice and brand**
1. How should writing sound (plain, warm, formal, bold)?
2. Words or phrases to prefer?
3. Words or phrases to avoid?
4. One-line positioning: who you serve and why you are different?

→ `org/brand/voice.md`; `org/marketing/positioning.md`; glossary terms → `org/glossary.md`.

**Group F · Policies**
1. AI use: what may assistants do alone, and what needs your OK?
2. Engineering or code rules (tests, review, deploy, branches)?
3. Confirm: secrets stay in a password manager, never in PAW?

→ `org/policies/ai-use.md`; `org/policies/engineering.md`; `org/policies/secrets.md` (locked; explicit yes before save).

**Group G · Projects**
1. What projects are active right now (names and one-line purpose)?
2. What is on deck next?
3. Any project an assistant should treat as private to you only?

→ `me/projects/` (one short markdown file per project, or a simple list in `me/about-me.md` if they prefer); private ones stay under `me/personal/` only if they ask.

### Question-to-file table

| Topic | Example questions | Writes to |
|---|---|---|
| Name, role, goals, preferences | Group A 1-4 | `me/about-me.md` |
| Never-do list | Group A 5 | `me/about-me.md`, `org/policies/ai-use.md`, `CLAUDE.md`, `AGENTS.md` |
| Company name | Group B 1 | `paw.yaml` `organization.name`, `org/company.md` |
| What you sell | Group B 2 | `org/company.md` |
| Market / customer type | Group B 3 | `org/company.md`, `org/marketing/positioning.md` |
| Mission | Group B 4 | `org/company.md` |
| Hard rules | Group B 5 | `org/company.md`, relevant `org/policies/*.md` |
| Teams and ownership | Group C 1-3 | `paw.yaml` `departments`, `owners.departments`, `departments/<team>/CONTEXT.md` |
| Team voice | Group C 4 | `departments/<team>/voice.md` |
| Tools (names only) | Group D | `org/tools.md` |
| Writing voice / brand words | Group E 1-3 | `org/brand/voice.md`, `org/glossary.md` |
| Positioning | Group E 4 | `org/marketing/positioning.md` |
| AI use rules | Group F 1 | `org/policies/ai-use.md` |
| Engineering / code rules | Group F 2 | `org/policies/engineering.md` |
| Secrets policy | Group F 3 | `org/policies/secrets.md` |
| Current projects | Group G | `me/projects/*.md` or `me/about-me.md` |
| Owner email (optional) | "Who should own the org pack?" | `paw.yaml` `owners.org` |

---

## Phase 2: Write (create skeleton, save from answers, confirm)

1. **Ensure the tree exists.** If `~/workspace/PAW` (or the user's chosen PAW root) is missing, copy `paw-skeleton` there, or create the same files. Never overwrite filled files without saying so.
2. **Draft from answers.** Fill each mapped file. Keep placeholders only where the user skipped.
3. **Show a short summary** before saving, for example:
   - `org/company.md`: company name, what you sell, mission
   - `departments/ops/CONTEXT.md`: new team pack
   - `me/about-me.md`: role and preferences
   - `paw.yaml`: org name and departments list
4. **Ask the user to confirm or correct.** On yes, write the files. On corrections, adjust and confirm once more for locked policy files.
5. **Changelog.** Append to `me/CHANGELOG.md`:
   ```
   ## YYYY-MM-DD (America/New_York)
   - Initial PAW filled from interview: company, teams, about-me, tools, policies.
   ```
6. **Smoke check.** Answer one question from PAW alone (for example "what are our hard rules?") and cite the file.

7. **Point their other AI tools at PAW.** Ask which other AI tools they use, then follow
   `references/wiring.md`: a thin pointer file for command-line tools, a paste block for web
   chatbots. Atomic writes the Claude Code and Codex pointers itself.
8. **Teach the test.** "Open one of your AI tools somewhere unrelated and ask it something only
   your setup would know, like your main rule. If it answers right, it is working."

---

## Phase 3: Going forward (standing behavior)

This phase never ends. It is how every session should treat PAW.

### Session start
- Read `paw.yaml` and follow its `load:` rules for the current job.
- Policies load first and cannot be overridden.
- Stop when the token budget is spent; list remaining paths instead of stuffing them.

### When the user shares a lasting fact
Examples: a new preference, hard rule, tool, team, project, brand word, or never-do.
1. Propose the **exact file** (and section or bullet) to update.
2. For normal files under `me/` (except `me/personal/`) and most org/department docs: save after a quick yes.
3. For `org/policies/**` and other locked paths listed in `paw.yaml` `policies:`: require an **explicit** yes naming that file.
4. Never write into `me/personal/` unless the user asks to put something private there.
5. Append a dated line to `me/CHANGELOG.md`.

### Periodic follow-ups
- If important files are still placeholders, or a file's `reviewed` date in `paw.yaml` is missing or older than **90 days**, ask a few follow-up interview questions (still 3 to 5, skippable) to fill gaps.
- After updates, refresh `files.<path>.reviewed` in `paw.yaml` when you touch that file.

### Secrets (always)
- Never store passwords, keys, tokens, or certificates in PAW, chat, or git.
- If offered, refuse, do not echo the value, and point to a password manager.

---

## Acceptance checklist

- [ ] Interview run by the agent (not dumped on the user as homework)
- [ ] `paw.yaml` names THEIR org and lists real or "just-me" departments
- [ ] `me/about-me.md` filled from answers
- [ ] At least one department CONTEXT (or a clear "solo" department)
- [ ] Policies present; secrets policy says password manager only
- [ ] User confirmed the write summary before save
- [ ] `me/CHANGELOG.md` has an initial dated entry
- [ ] No secrets or customer PII in any file
- [ ] Agent can answer a policy or company question from PAW alone

## Reference files

- `references/roles.md`: optional role starter kits for team packs. Shapes only, no personal data.
- `references/wiring.md`: how to point other AI tools at PAW, per tool, with the pointer format.
- `paw-skeleton/`: the empty tree to match.

## Non-goals

- Do not build any other layout in the PAW folder, whatever name the request used.

- Do not copy another organization's PAW contents into this one.
- Do not put credentials or private customer data in PAW.
- Do not silently overwrite locked policy files.
- Do not replace the interview with "here is a blank template, good luck."
