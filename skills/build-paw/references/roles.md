# Role starter kits

Optional quick-picks for Group B of the interview (teams and kinds of work). A role here is a
shape, not a person's data: no names, companies or projects are baked in. Use one when the
person's work matches it, so you ask sharper questions and seed a better team pack. When nothing
fits, ask the plain free-form question instead. Most people match more than one.

Offer it like this, adapted to how technical they are: "Some of these might match what you do.
Pick any that fit, or tell me in your own words."

Each role becomes one team pack at `departments/<id>/` with a `CONTEXT.md` (and `voice.md`,
`skills/`, `templates/` when the person wants them). Add the id to `departments:` in `paw.yaml`.
A role never changes whose facts go in the files: every fact comes from this person.

For each role below:

- **Pack:** the default `departments/<id>` name.
- **Stays put:** what the pack's `CONTEXT.md` should hold (rules and references that rarely change).
- **Working notes:** what changes per job. Keep these out of PAW (Personal Artificial Workflows) unless the person asks; PAW holds
  how the work is done, not the work itself.
- **Steps:** a usual order of work to record under "Process" in `CONTEXT.md`, with a person
  checking between steps. Rename or drop steps to match how they really work.
- **Ask:** two or three follow-up questions to use in place of the generic ones.

---

## Developer / Engineering
- **Pack:** `engineering`
- **Stays put:** coding conventions, stack and tooling, where repos live, review and pull request
  rules, branch and deploy rules, testing expectations.
- **Working notes:** per-repo or per-feature notes. Never a copy of the code; that lives in its repo.
- **Steps:** usually none. Release notes can be: gather, draft, review, publish.
- **Ask:** Which repos and stacks matter most? Any hard rules (branch policy, no made-up data,
  secrets only in environment settings)? Where do repos live on disk?

## Researcher / R&D
- **Pack:** `research`
- **Stays put:** research standards (citation style, what counts as a good source), a glossary,
  earlier findings worth not redoing.
- **Working notes:** per-topic questions and source material, then briefs and findings.
- **Steps:** intake, research, synthesis, output.
- **Ask:** What counts as a trustworthy source for you? What format do you want findings in?

## Accounting / Finance
- **Pack:** `finance`
- **Stays put:** chart-of-accounts conventions, reporting schedule, who approves what, and a hard
  rule against inventing numbers.
- **Working notes:** per-period statements and reports. Never account numbers or logins.
- **Steps:** intake, reconcile, report.
- **Ask:** How often do you report? What must never be guessed or estimated? Who signs off?

## Marketing / Content
- **Pack:** `marketing`
- **Stays put:** brand voice, style guide, channels, banned words and claims, the approval rule
  (draft versus publish). Voice also belongs in `org/brand/voice.md`.
- **Working notes:** per-campaign brief and drafts.
- **Steps:** brief, draft, review, publish.
- **Ask:** What is the voice in three or four words? What needs sign-off? Which channels?

## Video / Creative Production
- **Pack:** `production`
- **Stays put:** style conventions, where brand assets live (by path, never the files), format
  specs per platform.
- **Working notes:** per-project script and brief. Large files stay on disk; PAW names the path.
- **Steps:** concept, script, edit, delivery.
- **Ask:** How long is a typical project? Where does footage live? Any required intro, outro or
  disclaimer?

## Sales / Business Development
- **Pack:** `sales`
- **Stays put:** pitch structure, pricing and discount rules, what qualifies a lead, tone.
- **Working notes:** per-deal approach. Never contact or account details; those stay in the CRM.
- **Steps:** qualify, pitch, negotiate, close.
- **Ask:** What rules a lead out fast? What can never be discounted without approval?

## Support / Operations
- **Pack:** `support` or `ops`
- **Stays put:** escalation rules, tone with upset customers, what the team can decide and what
  must be handed off.
- **Working notes:** per-ticket notes. Never customer personal data.
- **Steps:** usually triage, then resolve or escalate.
- **Ask:** What must always go to a person? What response time do you promise?

## Legal / Compliance
- **Pack:** `legal`
- **Stays put:** defined terms, required disclaimers, what can never be stated as fact without
  review.
- **Working notes:** highly sensitive. Confirm before storing anything, and keep it out of any
  block pasted into a web chatbot.
- **Steps:** draft, then a required human review before anything is final.
- **Ask:** What must a person always review? Which topics should never be handled unsupervised?

## HR / People
- **Pack:** `people`
- **Stays put:** policy summaries (never HR records), tone for sensitive conversations.
- **Working notes:** keep empty by default. Most HR detail is personal data; point to the HR
  system instead.
- **Steps:** none.
- **Ask:** Is there anything this pack should refuse to hold (names, health details, pay)?

## Design
- **Pack:** `design`
- **Stays put:** where the design system lives (by path), component conventions, the
  accessibility bar.
- **Working notes:** per-project brief and handoff spec.
- **Steps:** brief, concept, spec, handoff.
- **Ask:** Where does the design system live? Who approves a design as final?

## Writing / Author
- **Pack:** `writing`
- **Stays put:** voice, style guide, continuity facts for fiction or source conventions for
  nonfiction.
- **Working notes:** per-piece drafts.
- **Steps:** outline, draft, revise, final.
- **Ask:** What is the voice? Which facts must stay consistent across pieces?

## Executive / Administration
- **Pack:** `administration`
- **Stays put:** scheduling rules (who can book, what needs confirmation before it is sent),
  naming conventions, weekly and monthly routines.
- **Working notes:** per-day or per-week briefs and agendas. Never account numbers or passwords.
- **Steps:** gather, draft, send.
- **Ask:** What needs your confirmation before it is sent or booked? Any daily or weekly routine?

---

## Using this during the interview

1. After the Group B questions, name the shapes in one line and let them pick, skip or describe
   their own.
2. For each role they pick, ask only that role's follow-ups.
3. A role with sensitive-data cautions (Legal, HR, Support) means ask before writing, not skip the
   pack.
4. If their work matches nothing here, build the pack free-form. That is normal.
