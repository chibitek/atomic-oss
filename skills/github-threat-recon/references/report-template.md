# Report Templates

Every run writes a file. Chat output is not a deliverable.

Filename: `threat-report-<target>-<YYYY-MM-DD>.md`

Pick the template by audience. When unsure, write the executive report and attach the technical one as an appendix — a technical reader can always go deeper, while a non-technical reader given the technical report will simply not read it.

---

## Standard scope language

Include verbatim in every report. This paragraph is what makes the report safe to hand to someone else.

> **Scope and limitations.** This analysis is a static review of the code as of the commit identified above. It does not execute the target and therefore cannot observe runtime-only or time-delayed behavior. It cannot fully evaluate compiled binaries, minified bundles, or code fetched at runtime from external sources. A finding of NO FINDINGS means no indicators were identified within the stated coverage; it is not a certification that the code is safe. Code that changes after this analysis, including through unpinned dependencies or mutable version tags, is outside its scope.

---

## Template A: Executive Report

For a decision maker who needs to act, not audit.

```markdown
# Security Review: [Target Name]

**Verdict: [VERDICT]**

Reviewed [date] · [target name] version [x.y.z] · commit [short sha]

## What this is

[Two or three sentences in plain language. What the software does, who
publishes it, why it was reviewed. No jargon.]

## Bottom line

[One paragraph. The decision, and the single most important reason for it.
If the verdict is anything other than NO FINDINGS, state clearly what
happens if it is installed anyway.]

## What we found

**[Finding title]** — [Severity], [Confidence]
[Two or three sentences in plain language. What the code does, and what
that means for the reader. No file paths or code in this section.]

[Repeat for the top three findings maximum. Everything else goes to the
appendix. A list of twenty findings communicates less than a list of three.]

## What we recommend

1. [Most important action, stated as an action]
2. [Next]
3. [Next]

## What this review covered

Analyzed: [file count] files, [what was included]
Not analyzed: [what was skipped, and why]
Method: static analysis; the code was not executed

[Standard scope language]

---

## Appendix: Technical Detail

[Full Template B content]
```

---

## Template B: Technical Report

For an engineer who will verify the findings.

```markdown
# Threat Analysis: [Target]

## Target

| | |
|---|---|
| Name | [name] |
| Version | [version] |
| Source | [URL] |
| Commit | [full sha] |
| Publisher | [account/org, account age] |
| Ecosystem | [npm / PyPI / GitHub / marketplace] |
| Analyzed | [date] |
| Analyst | [Claude via github-threat-recon vN] |

## Verdict

**[VERDICT]**

Derived from: [which verdict-table rule applied]

| Severity | Confirmed | Suspected | Anomalous |
|----------|-----------|-----------|-----------|
| Critical | | | |
| High | | | |
| Medium | | | |
| Low | | | |

## Coverage

| Layer | Status | Notes |
|-------|--------|-------|
| 0 Ingestion | | |
| 1A AI-targeted | | |
| 1B Intent/identity | | |
| 1C Code patterns | | |
| 1D Dependencies/hooks | | |
| 1E CI/CD | | |
| 1F Infrastructure/history | | |

Files analyzed: [n] of [total]
Excluded: [what and why]
Git history: [available / unavailable — shallow clone]

## Findings

### F-01: [Title]

| | |
|---|---|
| Severity | [CRITICAL/HIGH/MEDIUM/LOW] |
| Confidence | [CONFIRMED/SUSPECTED/ANOMALOUS] |
| Location | `[file:line]` |
| Reference | [CWE-nnn / ATT&CK Tnnnn / ATLAS / OWASP LLMnn] |

**Mechanism**
[What the code does, technically and precisely.]

**Evidence**
```[language]
[exact quoted code or pattern]
```

**Impact**
[What an attacker gains. Be concrete.]

**Benign explanation**
[Required for SUSPECTED and ANOMALOUS. What legitimate reason could
produce this pattern, and what would confirm or rule it out. Omit only
for CONFIRMED findings where no benign reading exists.]

**Remediation**
[What to do.]

[Repeat per finding, ordered by severity then confidence.]

## Unvettable components

Components whose behavior could not be determined. **This analysis does not
speak to these.**

| Component | Why unvettable | Risk |
|-----------|----------------|------|

## Dependency summary

| Package | Version | Pinned | Registry | Hooks | Advisories |
|---------|---------|--------|----------|-------|------------|

Direct: [n] · Transitive: [n] · With install hooks: [n] · Unresolvable: [n]

## Network and infrastructure

| Destination | Context | Documented | Assessment |
|-------------|---------|------------|------------|

## Recommended actions

**Immediate**
- [ ] [action]

**Before use**
- [ ] [action]

**Ongoing**
- [ ] [action]

[Standard scope language]
```

---

## Template C: Quick Verdict

For a fast check where a full report is overkill. Still write the file.

```markdown
# Quick Check: [Target]

**[VERDICT]** — reviewed [date], commit [short sha]

[One paragraph: what it is, what was found, what to do.]

**Checked:** [layers run]
**Not checked:** [what was skipped]

**Findings**
- [Severity] [Confidence] — [one line] — `[file:line]`

[Standard scope language]
```

---

## Writing rules

**Verdict language.** Never write "safe" or "clean." Write "NO FINDINGS" with a coverage statement. You cannot prove absence, and the word "safe" becomes a liability the moment something is later discovered.

**Confidence is not optional.** Every finding carries one. A report where everything is CONFIRMED is not credible; a report where everything is SUSPECTED is not useful.

**Quote the evidence.** A finding without a quoted line cannot be verified by the reader, and an unverifiable finding is an assertion.

**Give the benign explanation.** For anything short of CONFIRMED, state what innocent thing could produce the same pattern. This is what separates a security review from a scanner dump, and it is what makes the reader trust the CONFIRMED findings.

**Three findings, not twenty.** In the executive summary, rank and cut. A reader who sees twenty findings acts on none.

**Name the unvettable.** The most dangerous report is one that implies complete coverage. If a binary blob could not be inspected, that sentence is more important than any finding above it.

**No hedging on CRITICAL.** If the code steals credentials, write that the code steals credentials. Precision is not the same as caution.

**Date and pin everything.** Target version, commit SHA, analysis date. A report without these cannot be reproduced or aged out, and stale security reports get reused.
